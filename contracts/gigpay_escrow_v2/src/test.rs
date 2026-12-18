use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token, vec, Address, BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};

use crate::errors::EscrowError;
use crate::events::{
    TaskAcceptedEvent, TaskFundedEvent, TaskRefundedEvent, TaskReleasedEvent, TaskSubmittedEvent,
};
use crate::storage::{
    add_total_locked, extend_instance_clamped, get_config, get_task, is_zero_hash,
    required_active_task_ttl, set_config, set_task, sub_total_locked, ACTIVE_TASK_BUFFER_LEDGERS,
    LEDGERS_PER_DAY, MIN_ACTIVE_TASK_TTL,
};
use crate::types::{
    ContractConfig, RefundReason, ReleaseReason, TaskStatus, CONTRACT_VERSION,
    MAX_ACCEPT_WINDOW_SECS, MAX_ALLOWED_TOKENS, MAX_DELIVERY_WINDOW_SECS, MAX_PROOF_REVISIONS,
    MAX_REVIEW_WINDOW_SECS, MIN_ACCEPT_WINDOW_SECS, MIN_DELIVERY_WINDOW_SECS,
    MIN_REVIEW_WINDOW_SECS,
};
use crate::{GigPayEscrowV2, GigPayEscrowV2Client};

struct TestFixture<'a> {
    env: Env,
    contract_id: Address,
    client: GigPayEscrowV2Client<'a>,
    token_id: Address,
    token: token::Client<'a>,
    alice: Address,
    bob: Address,
    arb: Address,
}

impl<'a> TestFixture<'a> {
    fn new(mock_all: bool) -> Self {
        let env = Env::default();
        env.ledger().with_mut(|li| {
            li.timestamp = 1_700_000_000;
        });
        if mock_all {
            env.mock_all_auths();
        }

        let token_admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(token_admin);
        let token_id = sac.address();
        let sac_client = token::StellarAssetClient::new(&env, &token_id);
        let token = token::Client::new(&env, &token_id);

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let arb = Address::generate(&env);

        if mock_all {
            sac_client.mint(&alice, &1_000_000_000);
        } else {
            env.mock_all_auths();
            sac_client.mint(&alice, &1_000_000_000);
            env.set_auths(&[]);
        }

        let mut allowed = Vec::new(&env);
        allowed.push_back(token_id.clone());

        let contract_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
        let client = GigPayEscrowV2Client::new(&env, &contract_id);

        Self {
            env,
            contract_id,
            client,
            token_id,
            token,
            alice,
            bob,
            arb,
        }
    }

    fn default_deadlines(&self) -> (u64, u64, u64) {
        let now = self.env.ledger().timestamp();
        (
            now + MIN_ACCEPT_WINDOW_SECS,
            now + MIN_ACCEPT_WINDOW_SECS + MIN_DELIVERY_WINDOW_SECS + 86_400,
            MIN_REVIEW_WINDOW_SECS,
        )
    }

    fn fund_default(&self, amount: i128) -> u64 {
        let (accept_dl, delivery_dl, review_win) = self.default_deadlines();
        self.client.fund_task(
            &self.alice,
            &self.bob,
            &self.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &Some(self.arb.clone()),
        )
    }

    fn proof(&self, byte: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[byte; 32])
    }
}

fn assert_contract_event<T: TryFromVal<Env, Val> + PartialEq + core::fmt::Debug>(
    env: &Env,
    contract_id: &Address,
    expected_topics: Vec<Val>,
    expected_data: &T,
) {
    let events = env.events().all();
    let found = events
        .iter()
        .filter(|(addr, _, _)| addr == contract_id)
        .last()
        .unwrap();
    assert_eq!(found.1, expected_topics);
    let decoded = T::try_from_val(env, &found.2).unwrap();
    assert_eq!(&decoded, expected_data);
}

#[test]
fn test_constructor_initializes_config_and_deduplicates_tokens() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let token_a = Address::generate(&env);
    let token_b = Address::generate(&env);

    let mut allowed = Vec::new(&env);
    allowed.push_back(token_a.clone());
    allowed.push_back(token_b.clone());
    allowed.push_back(token_a.clone());

    let contract_id = env.register(
        GigPayEscrowV2,
        (Some(admin.clone()), allowed, 1_000_000_i128),
    );
    let client = GigPayEscrowV2Client::new(&env, &contract_id);

    let cfg = client.get_config();
    assert_eq!(cfg.version, CONTRACT_VERSION);
    assert_eq!(cfg.admin, Some(admin));
    assert_eq!(cfg.pending_admin, None);
    assert!(!cfg.funding_paused);
    assert_eq!(cfg.min_escrow_amount, 1_000_000);
    assert_eq!(cfg.allowed_tokens.len(), 2);
    assert_eq!(client.get_task_counter(), 0);
    assert_eq!(client.get_total_locked(&token_a), 0);
    assert_eq!(client.get_total_locked(&token_b), 0);
}

#[test]
fn test_constructor_accepts_none_admin() {
    let env = Env::default();
    let token = Address::generate(&env);
    let mut allowed = Vec::new(&env);
    allowed.push_back(token);

    let contract_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
    let client = GigPayEscrowV2Client::new(&env, &contract_id);

    let cfg = client.get_config();
    assert_eq!(cfg.admin, None);
    assert_eq!(cfg.allowed_tokens.len(), 1);
}

#[test]
#[should_panic]
fn test_constructor_rejects_zero_min_amount() {
    let env = Env::default();
    let token = Address::generate(&env);
    let mut allowed = Vec::new(&env);
    allowed.push_back(token);

    env.register(GigPayEscrowV2, (None::<Address>, allowed, 0_i128));
}

#[test]
#[should_panic]
fn test_constructor_rejects_negative_min_amount() {
    let env = Env::default();
    let token = Address::generate(&env);
    let mut allowed = Vec::new(&env);
    allowed.push_back(token);

    env.register(GigPayEscrowV2, (None::<Address>, allowed, -10_i128));
}

#[test]
#[should_panic]
fn test_constructor_rejects_empty_allowlist() {
    let env = Env::default();
    let allowed: Vec<Address> = Vec::new(&env);
    env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
}

#[test]
#[should_panic]
fn test_constructor_rejects_allowlist_over_max() {
    let env = Env::default();
    let mut allowed = Vec::new(&env);
    for _ in 0..=MAX_ALLOWED_TOKENS {
        allowed.push_back(Address::generate(&env));
    }
    env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
}

#[test]
fn test_get_task_missing_returns_task_not_found_error() {
    let env = Env::default();
    let token = Address::generate(&env);
    let mut allowed = Vec::new(&env);
    allowed.push_back(token);

    let contract_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
    let client = GigPayEscrowV2Client::new(&env, &contract_id);

    let res = client.try_get_task(&1);
    assert_eq!(res, Err(Ok(EscrowError::TaskNotFound)));
}

#[test]
fn test_ttl_clamping_handles_short_max_ttl() {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.max_entry_ttl = 7 * LEDGERS_PER_DAY;
    });

    let token = Address::generate(&env);
    let mut allowed = Vec::new(&env);
    allowed.push_back(token);

    let contract_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
    env.as_contract(&contract_id, || {
        extend_instance_clamped(&env, 14 * LEDGERS_PER_DAY, 60 * LEDGERS_PER_DAY);
    });

    assert_eq!(
        required_active_task_ttl(1_000, 1_000 + 86_400),
        MIN_ACTIVE_TASK_TTL
    );
    assert!(required_active_task_ttl(1_000, 1_000 + 180 * 86_400) > MIN_ACTIVE_TASK_TTL);
}

#[test]
fn test_total_locked_checked_accounting_and_zero_hash_guard() {
    let env = Env::default();
    let token = Address::generate(&env);
    let mut allowed = Vec::new(&env);
    allowed.push_back(token.clone());

    let contract_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
    env.as_contract(&contract_id, || {
        assert_eq!(add_total_locked(&env, &token, 5_000_000), Ok(5_000_000));
        assert_eq!(sub_total_locked(&env, &token, 2_000_000), Ok(3_000_000));
        assert_eq!(
            sub_total_locked(&env, &token, 4_000_000),
            Err(EscrowError::InvalidState)
        );
        assert_eq!(
            add_total_locked(&env, &token, 0),
            Err(EscrowError::InvalidAmount)
        );

        let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
        assert!(is_zero_hash(&zero_hash));

        let non_zero_hash = BytesN::from_array(&env, &[7u8; 32]);
        assert!(!is_zero_hash(&non_zero_hash));
    });
}

#[test]
fn test_lifecycle_cancel_funded_task() {
    let fx = TestFixture::new(true);
    let initial_alice = fx.token.balance(&fx.alice);
    let amount = 5_000_000_i128;
    let (accept_dl, delivery_dl, review_win) = fx.default_deadlines();
    let now = fx.env.ledger().timestamp();

    let task_id = fx.client.fund_task(
        &fx.alice,
        &fx.bob,
        &fx.token_id,
        &amount,
        &accept_dl,
        &delivery_dl,
        &review_win,
        &None,
    );
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "funded").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskFundedEvent {
            client: fx.alice.clone(),
            freelancer: fx.bob.clone(),
            token: fx.token_id.clone(),
            amount,
            funded_at: now,
            accept_deadline: accept_dl,
            delivery_deadline: delivery_dl,
            review_window_secs: review_win,
            arbitrator: None,
        },
    );
    assert_eq!(task_id, 1);
    assert_eq!(fx.token.balance(&fx.alice), initial_alice - amount);
    assert_eq!(fx.token.balance(&fx.contract_id), amount);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), amount);

    fx.client.cancel_task(&task_id);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "refunded").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskRefundedEvent {
            reason: RefundReason::Cancelled,
            client: fx.alice.clone(),
            amount,
            settled_at: now,
        },
    );
    let task = fx.client.get_task(&task_id);
    assert_eq!(task.status, TaskStatus::Refunded);
    assert_eq!(task.settled_at, Some(now));
    assert_eq!(fx.token.balance(&fx.alice), initial_alice);
    assert_eq!(fx.token.balance(&fx.contract_id), 0);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}

#[test]
fn test_lifecycle_direct_approve_from_accepted() {
    let fx = TestFixture::new(true);
    let amount = 10_000_000_i128;
    let task_id = fx.fund_default(amount);

    fx.env.ledger().with_mut(|li| li.timestamp += 600);
    let accepted_at = fx.env.ledger().timestamp();
    fx.client.accept_task(&task_id);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "accepted").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskAcceptedEvent {
            freelancer: fx.bob.clone(),
            accepted_at,
        },
    );

    fx.env.ledger().with_mut(|li| li.timestamp += 1_000);
    let settled_at = fx.env.ledger().timestamp();
    fx.client.approve_task(&task_id, &None);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "released").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskReleasedEvent {
            reason: ReleaseReason::ClientApproved,
            freelancer: fx.bob.clone(),
            amount,
            proof_hash: None,
            settled_at,
        },
    );

    let task = fx.client.get_task(&task_id);
    assert_eq!(task.status, TaskStatus::Released);
    assert_eq!(task.accepted_at, Some(accepted_at));
    assert_eq!(task.settled_at, Some(settled_at));
    assert_eq!(fx.token.balance(&fx.bob), amount);
    assert_eq!(fx.token.balance(&fx.contract_id), 0);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}

#[test]
fn test_lifecycle_submit_five_revisions_and_hash_bound_approve() {
    let fx = TestFixture::new(true);
    let amount = 8_000_000_i128;
    let task_id = fx.fund_default(amount);
    fx.client.accept_task(&task_id);

    let mut last_proof = fx.proof(1);
    for rev in 1..=MAX_PROOF_REVISIONS {
        fx.env.ledger().with_mut(|li| li.timestamp += 1_000);
        let now = fx.env.ledger().timestamp();
        last_proof = fx.proof(rev as u8);
        fx.client.submit_work(&task_id, &last_proof);
        assert_contract_event(
            &fx.env,
            &fx.contract_id,
            vec![
                &fx.env,
                Symbol::new(&fx.env, "escrow").into_val(&fx.env),
                Symbol::new(&fx.env, "submitted").into_val(&fx.env),
                task_id.into_val(&fx.env),
            ],
            &TaskSubmittedEvent {
                freelancer: fx.bob.clone(),
                proof_hash: last_proof.clone(),
                revision_count: rev,
                submitted_at: now,
                review_deadline: now + MIN_REVIEW_WINDOW_SECS,
            },
        );

        let task = fx.client.get_task(&task_id);
        assert_eq!(task.status, TaskStatus::Submitted);
        assert_eq!(task.revision_count, rev);
        assert_eq!(task.proof_hash, Some(last_proof.clone()));
        assert_eq!(task.review_deadline, Some(now + MIN_REVIEW_WINDOW_SECS));
    }

    assert_eq!(
        fx.client.try_submit_work(&task_id, &fx.proof(99)),
        Err(Ok(EscrowError::MaxRevisionsReached))
    );

    let settled_at = fx.env.ledger().timestamp();
    fx.client.approve_task(&task_id, &Some(last_proof.clone()));
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "released").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskReleasedEvent {
            reason: ReleaseReason::ClientApproved,
            freelancer: fx.bob.clone(),
            amount,
            proof_hash: Some(last_proof),
            settled_at,
        },
    );
    let task = fx.client.get_task(&task_id);
    assert_eq!(task.status, TaskStatus::Released);
    assert_eq!(fx.token.balance(&fx.bob), amount);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}

#[test]
fn test_lifecycle_delivery_timeout_and_review_timeout() {
    let fx = TestFixture::new(true);
    let initial_alice = fx.token.balance(&fx.alice);
    let amount = 4_000_000_i128;

    let task1 = fx.fund_default(amount);
    fx.client.accept_task(&task1);
    let dl1 = fx.client.get_task(&task1).delivery_deadline;

    fx.env.ledger().with_mut(|li| li.timestamp = dl1);
    assert_eq!(
        fx.client.try_claim_delivery_timeout(&task1),
        Err(Ok(EscrowError::DeadlineNotReached))
    );

    fx.env.ledger().with_mut(|li| li.timestamp = dl1 + 1);
    fx.client.claim_delivery_timeout(&task1);
    assert_eq!(fx.client.get_task(&task1).status, TaskStatus::Refunded);
    assert_eq!(fx.token.balance(&fx.alice), initial_alice);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);

    let task2 = fx.fund_default(amount);
    fx.client.accept_task(&task2);
    let proof = fx.proof(42);
    fx.client.submit_work(&task2, &proof);
    let rev_dl = fx.client.get_task(&task2).review_deadline.unwrap();

    fx.env.ledger().with_mut(|li| li.timestamp = rev_dl);
    assert_eq!(
        fx.client.try_claim_review_timeout(&task2),
        Err(Ok(EscrowError::DeadlineNotReached))
    );

    fx.env.ledger().with_mut(|li| li.timestamp = rev_dl + 1);
    fx.client.claim_review_timeout(&task2);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "released").into_val(&fx.env),
            task2.into_val(&fx.env),
        ],
        &TaskReleasedEvent {
            reason: ReleaseReason::ReviewTimeout,
            freelancer: fx.bob.clone(),
            amount,
            proof_hash: Some(proof),
            settled_at: rev_dl + 1,
        },
    );
    assert_eq!(fx.client.get_task(&task2).status, TaskStatus::Released);
    assert_eq!(fx.token.balance(&fx.bob), amount);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}

#[test]
fn test_unmocked_auth_matrix_all_seven_entrypoints() {
    let fx = TestFixture::new(false);
    let (accept_dl, delivery_dl, review_win) = fx.default_deadlines();
    let amount = 2_000_000_i128;

    // 1. fund_task: no auth & wrong signer fail
    assert!(fx
        .client
        .try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None,
        )
        .is_err());

    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "fund_task",
            args: (
                fx.alice.clone(),
                fx.bob.clone(),
                fx.token_id.clone(),
                amount,
                accept_dl,
                delivery_dl,
                review_win,
                None::<Address>,
            )
                .into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx
        .client
        .try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None,
        )
        .is_err());

    // Valid auth for fund_task (client + token::transfer sub-invoke)
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "fund_task",
            args: (
                fx.alice.clone(),
                fx.bob.clone(),
                fx.token_id.clone(),
                amount,
                accept_dl,
                delivery_dl,
                review_win,
                None::<Address>,
            )
                .into_val(&fx.env),
            sub_invokes: &[MockAuthInvoke {
                contract: &fx.token_id,
                fn_name: "transfer",
                args: (fx.alice.clone(), fx.contract_id.clone(), amount).into_val(&fx.env),
                sub_invokes: &[],
            }],
        },
    }]);
    let task1 = fx.client.fund_task(
        &fx.alice,
        &fx.bob,
        &fx.token_id,
        &amount,
        &accept_dl,
        &delivery_dl,
        &review_win,
        &None,
    );

    // 2. cancel_task: no auth & wrong party fail, client succeeds
    fx.env.set_auths(&[]);
    assert!(fx.client.try_cancel_task(&task1).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "cancel_task",
            args: (task1,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx.client.try_cancel_task(&task1).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "cancel_task",
            args: (task1,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.cancel_task(&task1);

    // Fund task2 for accept_task, submit_work, approve_task
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "fund_task",
            args: (
                fx.alice.clone(),
                fx.bob.clone(),
                fx.token_id.clone(),
                amount,
                accept_dl,
                delivery_dl,
                review_win,
                None::<Address>,
            )
                .into_val(&fx.env),
            sub_invokes: &[MockAuthInvoke {
                contract: &fx.token_id,
                fn_name: "transfer",
                args: (fx.alice.clone(), fx.contract_id.clone(), amount).into_val(&fx.env),
                sub_invokes: &[],
            }],
        },
    }]);
    let task2 = fx.client.fund_task(
        &fx.alice,
        &fx.bob,
        &fx.token_id,
        &amount,
        &accept_dl,
        &delivery_dl,
        &review_win,
        &None,
    );

    // 3. accept_task: no auth & client auth fail, freelancer auth succeeds
    fx.env.set_auths(&[]);
    assert!(fx.client.try_accept_task(&task2).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "accept_task",
            args: (task2,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx.client.try_accept_task(&task2).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "accept_task",
            args: (task2,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.accept_task(&task2);

    // 4. submit_work: no auth & client auth fail, freelancer auth succeeds
    let proof = fx.proof(7);
    fx.env.set_auths(&[]);
    assert!(fx.client.try_submit_work(&task2, &proof).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "submit_work",
            args: (task2, proof.clone()).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx.client.try_submit_work(&task2, &proof).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "submit_work",
            args: (task2, proof.clone()).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.submit_work(&task2, &proof);

    // 5. approve_task: no auth & freelancer auth fail, client auth succeeds
    fx.env.set_auths(&[]);
    assert!(fx.client.try_approve_task(&task2, &None).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "approve_task",
            args: (task2, None::<BytesN<32>>).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx.client.try_approve_task(&task2, &None).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "approve_task",
            args: (task2, None::<BytesN<32>>).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.approve_task(&task2, &None);

    // 6. claim_delivery_timeout & 7. claim_review_timeout auth checks
    fx.env.mock_all_auths();
    let task3 = fx.fund_default(amount);
    fx.client.accept_task(&task3);
    let dl3 = fx.client.get_task(&task3).delivery_deadline;
    let task4 = fx.fund_default(amount);
    fx.client.accept_task(&task4);
    fx.client.submit_work(&task4, &proof);
    let rev_dl4 = fx.client.get_task(&task4).review_deadline.unwrap();
    fx.env.set_auths(&[]);

    fx.env
        .ledger()
        .with_mut(|li| li.timestamp = dl3.max(rev_dl4) + 1);
    assert!(fx.client.try_claim_delivery_timeout(&task3).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "claim_delivery_timeout",
            args: (task3,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx.client.try_claim_delivery_timeout(&task3).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "claim_delivery_timeout",
            args: (task3,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.claim_delivery_timeout(&task3);

    fx.env.set_auths(&[]);
    assert!(fx.client.try_claim_review_timeout(&task4).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "claim_review_timeout",
            args: (task4,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx.client.try_claim_review_timeout(&task4).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "claim_review_timeout",
            args: (task4,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.claim_review_timeout(&task4);
}

#[test]
fn test_fund_task_input_boundary_matrix() {
    let fx = TestFixture::new(true);
    let now = fx.env.ledger().timestamp();
    let (accept_dl, delivery_dl, review_win) = fx.default_deadlines();
    let amount = 2_000_000_i128;

    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &0,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidAmount))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &-5,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidAmount))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &999_999,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::AmountBelowMinimum))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.alice,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::SelfDealingNotAllowed))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.contract_id,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidPartyAddress))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.contract_id,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidPartyAddress))
    );

    let unlisted_token = Address::generate(&fx.env);
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &unlisted_token,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::TokenNotAllowed))
    );

    for bad_arb in [fx.alice.clone(), fx.bob.clone(), fx.contract_id.clone()] {
        assert_eq!(
            fx.client.try_fund_task(
                &fx.alice,
                &fx.bob,
                &fx.token_id,
                &amount,
                &accept_dl,
                &delivery_dl,
                &review_win,
                &Some(bad_arb)
            ),
            Err(Ok(EscrowError::InvalidArbitrator))
        );
    }

    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &(now + MIN_ACCEPT_WINDOW_SECS - 1),
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidDeadline))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &(now + MAX_ACCEPT_WINDOW_SECS + 1),
            &(now + MAX_ACCEPT_WINDOW_SECS + 1 + MIN_DELIVERY_WINDOW_SECS),
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidDeadline))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &(accept_dl + MIN_DELIVERY_WINDOW_SECS - 1),
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidDeadline))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &(now + MAX_DELIVERY_WINDOW_SECS + 1),
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::InvalidDeadline))
    );

    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &(MIN_REVIEW_WINDOW_SECS - 1),
            &None
        ),
        Err(Ok(EscrowError::InvalidReviewWindow))
    );
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &(MAX_REVIEW_WINDOW_SECS + 1),
            &None
        ),
        Err(Ok(EscrowError::InvalidReviewWindow))
    );

    fx.env.as_contract(&fx.contract_id, || {
        let mut cfg: ContractConfig = get_config(&fx.env).unwrap();
        cfg.funding_paused = true;
        set_config(&fx.env, &cfg);
    });
    assert_eq!(
        fx.client.try_fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &amount,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None
        ),
        Err(Ok(EscrowError::FundingPaused))
    );
}

#[test]
fn test_negative_state_deadline_and_dispute_freeze_matrix() {
    let fx = TestFixture::new(true);
    let amount = 3_000_000_i128;
    let zero_hash = BytesN::from_array(&fx.env, &[0u8; 32]);
    let proof_a = fx.proof(11);
    let proof_b = fx.proof(22);

    // Missing task returns TaskNotFound across entrypoints
    assert_eq!(
        fx.client.try_cancel_task(&99),
        Err(Ok(EscrowError::TaskNotFound))
    );
    assert_eq!(
        fx.client.try_accept_task(&99),
        Err(Ok(EscrowError::TaskNotFound))
    );
    assert_eq!(
        fx.client.try_submit_work(&99, &proof_a),
        Err(Ok(EscrowError::TaskNotFound))
    );
    assert_eq!(
        fx.client.try_approve_task(&99, &None),
        Err(Ok(EscrowError::TaskNotFound))
    );
    assert_eq!(
        fx.client.try_claim_delivery_timeout(&99),
        Err(Ok(EscrowError::TaskNotFound))
    );
    assert_eq!(
        fx.client.try_claim_review_timeout(&99),
        Err(Ok(EscrowError::TaskNotFound))
    );

    // Funded state rejects submit_work, approve_task, timeout claims
    let task1 = fx.fund_default(amount);
    assert_eq!(
        fx.client.try_submit_work(&task1, &proof_a),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_approve_task(&task1, &None),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_claim_delivery_timeout(&task1),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_claim_review_timeout(&task1),
        Err(Ok(EscrowError::InvalidState))
    );

    // Expired accept_deadline rejects accept_task
    let accept_dl = fx.client.get_task(&task1).accept_deadline;
    fx.env.ledger().with_mut(|li| li.timestamp = accept_dl + 1);
    assert_eq!(
        fx.client.try_accept_task(&task1),
        Err(Ok(EscrowError::DeadlineExpired))
    );
    fx.client.cancel_task(&task1);

    // Accepted state: cancel_task & accept_task & claim_review_timeout fail; EmptyHash fails
    let task2 = fx.fund_default(amount);
    fx.client.accept_task(&task2);
    assert_eq!(
        fx.client.try_cancel_task(&task2),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_accept_task(&task2),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_claim_review_timeout(&task2),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_submit_work(&task2, &zero_hash),
        Err(Ok(EscrowError::EmptyHash))
    );

    // Expired delivery_deadline rejects submit_work in Accepted
    let delivery_dl = fx.client.get_task(&task2).delivery_deadline;
    fx.env
        .ledger()
        .with_mut(|li| li.timestamp = delivery_dl + 1);
    assert_eq!(
        fx.client.try_submit_work(&task2, &proof_a),
        Err(Ok(EscrowError::DeadlineExpired))
    );

    // Submitted state: proof_hash mismatch, expired review_deadline, and Disputed freeze
    let task3 = fx.fund_default(amount);
    fx.client.accept_task(&task3);
    fx.client.submit_work(&task3, &proof_a);
    assert_eq!(
        fx.client.try_approve_task(&task3, &Some(proof_b.clone())),
        Err(Ok(EscrowError::ProofHashMismatch))
    );
    assert_eq!(
        fx.client.try_claim_delivery_timeout(&task3),
        Err(Ok(EscrowError::InvalidState))
    );

    // Disputed state freezes submit_work, approve_task, timeout claims
    fx.env.as_contract(&fx.contract_id, || {
        let mut t = get_task(&fx.env, task3).unwrap();
        t.status = TaskStatus::Disputed;
        set_task(&fx.env, &t);
    });
    assert_eq!(
        fx.client.try_submit_work(&task3, &proof_b),
        Err(Ok(EscrowError::TaskDisputed))
    );
    assert_eq!(
        fx.client.try_approve_task(&task3, &None),
        Err(Ok(EscrowError::TaskDisputed))
    );
    assert_eq!(
        fx.client.try_claim_delivery_timeout(&task3),
        Err(Ok(EscrowError::TaskDisputed))
    );
    assert_eq!(
        fx.client.try_claim_review_timeout(&task3),
        Err(Ok(EscrowError::TaskDisputed))
    );

    // Restore Submitted and advance past review_deadline -> submit_work rejects DeadlineExpired
    fx.env.as_contract(&fx.contract_id, || {
        let mut t = get_task(&fx.env, task3).unwrap();
        t.status = TaskStatus::Submitted;
        set_task(&fx.env, &t);
    });
    let rev_dl = fx.client.get_task(&task3).review_deadline.unwrap();
    fx.env.ledger().with_mut(|li| li.timestamp = rev_dl + 1);
    assert_eq!(
        fx.client.try_submit_work(&task3, &proof_b),
        Err(Ok(EscrowError::DeadlineExpired))
    );
}

mod fee_token {
    use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

    #[contracttype]
    #[derive(Clone)]
    enum Key {
        Bal(Address),
    }

    #[contract]
    pub struct FeeOnTransferToken;

    #[contractimpl]
    impl FeeOnTransferToken {
        pub fn mint(env: Env, to: Address, amount: i128) {
            let key = Key::Bal(to);
            let cur: i128 = env.storage().instance().get(&key).unwrap_or(0);
            env.storage().instance().set(&key, &(cur + amount));
        }

        pub fn balance(env: Env, id: Address) -> i128 {
            env.storage().instance().get(&Key::Bal(id)).unwrap_or(0)
        }

        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            from.require_auth();
            let from_key = Key::Bal(from);
            let to_key = Key::Bal(to);
            let from_bal: i128 = env.storage().instance().get(&from_key).unwrap_or(0);
            assert!(from_bal >= amount);
            let fee = amount / 100;
            let received = amount - fee;
            let to_bal: i128 = env.storage().instance().get(&to_key).unwrap_or(0);
            env.storage()
                .instance()
                .set(&from_key, &(from_bal - amount));
            env.storage().instance().set(&to_key, &(to_bal + received));
        }
    }
}

mod cei_token {
    use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

    use crate::GigPayEscrowV2Client;

    #[contracttype]
    #[derive(Clone)]
    enum Key {
        Bal(Address),
        Escrow,
        Reenter,
    }

    #[contract]
    pub struct CeiHookToken;

    #[contractimpl]
    impl CeiHookToken {
        pub fn configure(env: Env, escrow: Address, reenter: bool) {
            env.storage().instance().set(&Key::Escrow, &escrow);
            env.storage().instance().set(&Key::Reenter, &reenter);
        }

        pub fn mint(env: Env, to: Address, amount: i128) {
            let key = Key::Bal(to);
            let cur: i128 = env.storage().instance().get(&key).unwrap_or(0);
            env.storage().instance().set(&key, &(cur + amount));
        }

        pub fn balance(env: Env, id: Address) -> i128 {
            env.storage().instance().get(&Key::Bal(id)).unwrap_or(0)
        }

        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            from.require_auth();
            let escrow: Address = env.storage().instance().get(&Key::Escrow).unwrap();
            let reenter: bool = env.storage().instance().get(&Key::Reenter).unwrap_or(false);

            if from == escrow && reenter {
                GigPayEscrowV2Client::new(&env, &escrow).cancel_task(&1);
            }

            let from_key = Key::Bal(from);
            let to_key = Key::Bal(to);
            let from_bal: i128 = env.storage().instance().get(&from_key).unwrap_or(0);
            let to_bal: i128 = env.storage().instance().get(&to_key).unwrap_or(0);
            env.storage()
                .instance()
                .set(&from_key, &(from_bal - amount));
            env.storage().instance().set(&to_key, &(to_bal + amount));
        }
    }
}

use cei_token::{CeiHookToken, CeiHookTokenClient};
use fee_token::{FeeOnTransferToken, FeeOnTransferTokenClient};

#[test]
fn test_concurrent_multi_escrow_total_locked_solvency() {
    let fx = TestFixture::new(true);
    let a1 = 2_000_000_i128;
    let a2 = 3_500_000_i128;
    let a3 = 5_000_000_i128;

    let t1 = fx.fund_default(a1);
    assert_eq!(fx.token.balance(&fx.contract_id), a1);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), a1);

    let t2 = fx.fund_default(a2);
    assert_eq!(fx.token.balance(&fx.contract_id), a1 + a2);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), a1 + a2);

    let t3 = fx.fund_default(a3);
    assert_eq!(fx.token.balance(&fx.contract_id), a1 + a2 + a3);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), a1 + a2 + a3);

    fx.client.cancel_task(&t1);
    assert_eq!(fx.token.balance(&fx.contract_id), a2 + a3);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), a2 + a3);

    fx.client.accept_task(&t2);
    fx.client.submit_work(&t2, &fx.proof(9));
    fx.client.approve_task(&t2, &Some(fx.proof(9)));
    assert_eq!(fx.token.balance(&fx.contract_id), a3);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), a3);

    fx.client.accept_task(&t3);
    let dl3 = fx.client.get_task(&t3).delivery_deadline;
    fx.env.ledger().with_mut(|li| li.timestamp = dl3 + 1);
    fx.client.claim_delivery_timeout(&t3);
    assert_eq!(fx.token.balance(&fx.contract_id), 0);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}

#[test]
fn test_fee_on_transfer_token_rejected_with_full_rollback() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = 1_700_000_000);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let fee_token_id = env.register(FeeOnTransferToken, ());
    let fee_token = FeeOnTransferTokenClient::new(&env, &fee_token_id);
    fee_token.mint(&alice, &50_000_000);

    let mut allowed = Vec::new(&env);
    allowed.push_back(fee_token_id.clone());
    let escrow_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
    let escrow = GigPayEscrowV2Client::new(&env, &escrow_id);

    let now = env.ledger().timestamp();
    let res = escrow.try_fund_task(
        &alice,
        &bob,
        &fee_token_id,
        &10_000_000,
        &(now + MIN_ACCEPT_WINDOW_SECS),
        &(now + MIN_ACCEPT_WINDOW_SECS + MIN_DELIVERY_WINDOW_SECS + 86_400),
        &MIN_REVIEW_WINDOW_SECS,
        &None,
    );
    assert_eq!(res, Err(Ok(EscrowError::UnsupportedTokenBehavior)));
    assert_eq!(escrow.get_task_counter(), 0);
    assert_eq!(escrow.get_total_locked(&fee_token_id), 0);
    assert_eq!(escrow.try_get_task(&1), Err(Ok(EscrowError::TaskNotFound)));
    assert_eq!(fee_token.balance(&escrow_id), 0);
    assert_eq!(fee_token.balance(&alice), 50_000_000);
}

#[test]
fn test_cei_effects_and_events_precede_token_transfer() {
    let fx = TestFixture::new(true);
    let task_id = fx.fund_default(5_000_000);

    let fund_events = fx.env.events().all();
    let escrow_idx = fund_events
        .iter()
        .position(|(addr, _, _)| addr == fx.contract_id)
        .unwrap();
    let token_idx = fund_events
        .iter()
        .position(|(addr, _, _)| addr == fx.token_id)
        .unwrap();
    assert!(escrow_idx < token_idx);

    fx.client.cancel_task(&task_id);
    let cancel_events = fx.env.events().all();
    let escrow_idx = cancel_events
        .iter()
        .position(|(addr, _, _)| addr == fx.contract_id)
        .unwrap();
    let token_idx = cancel_events
        .iter()
        .position(|(addr, _, _)| addr == fx.token_id)
        .unwrap();
    assert!(escrow_idx < token_idx);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}

#[test]
#[should_panic]
fn test_cei_reentrancy_into_escrow_traps() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = 1_700_000_000);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let hook_token_id = env.register(CeiHookToken, ());
    let hook_token = CeiHookTokenClient::new(&env, &hook_token_id);

    let mut allowed = Vec::new(&env);
    allowed.push_back(hook_token_id.clone());
    let escrow_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
    let escrow = GigPayEscrowV2Client::new(&env, &escrow_id);

    hook_token.configure(&escrow_id, &true);
    hook_token.mint(&alice, &20_000_000);

    let now = env.ledger().timestamp();
    let task_id = escrow.fund_task(
        &alice,
        &bob,
        &hook_token_id,
        &5_000_000,
        &(now + MIN_ACCEPT_WINDOW_SECS),
        &(now + MIN_ACCEPT_WINDOW_SECS + MIN_DELIVERY_WINDOW_SECS + 86_400),
        &MIN_REVIEW_WINDOW_SECS,
        &None,
    );

    escrow.cancel_task(&task_id);
}

#[test]
fn test_dynamic_ttl_clamping_and_180_day_schedule() {
    let fx = TestFixture::new(true);
    fx.env.ledger().with_mut(|li| {
        li.max_entry_ttl = 7 * LEDGERS_PER_DAY;
    });

    let now = fx.env.ledger().timestamp();
    let one_day_ttl = required_active_task_ttl(now, now + 86_400 + MIN_REVIEW_WINDOW_SECS);
    let max_horizon_ttl =
        required_active_task_ttl(now, now + MAX_DELIVERY_WINDOW_SECS + MAX_REVIEW_WINDOW_SECS);
    assert_eq!(one_day_ttl, MIN_ACTIVE_TASK_TTL);
    assert!(max_horizon_ttl > ACTIVE_TASK_BUFFER_LEDGERS + MIN_ACTIVE_TASK_TTL);

    let task_id = fx.client.fund_task(
        &fx.alice,
        &fx.bob,
        &fx.token_id,
        &2_000_000,
        &(now + MIN_ACCEPT_WINDOW_SECS),
        &(now + MAX_DELIVERY_WINDOW_SECS),
        &MAX_REVIEW_WINDOW_SECS,
        &None,
    );
    fx.client.accept_task(&task_id);
    fx.client.submit_work(&task_id, &fx.proof(3));
    fx.client.approve_task(&task_id, &Some(fx.proof(3)));
    assert_eq!(fx.client.get_task(&task_id).status, TaskStatus::Released);
}
