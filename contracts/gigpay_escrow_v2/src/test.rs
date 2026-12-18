use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token, vec, Address, BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};

use crate::errors::EscrowError;
use crate::events::{
    AdminConfigEvent, PauseConfigEvent, PayoutClaimedEvent, SettlementProposedEvent,
    TaskAcceptedEvent, TaskDisputedEvent, TaskFundedEvent, TaskRefundedEvent, TaskReleasedEvent,
    TaskResolvedEvent, TaskSettledEvent, TaskSubmittedEvent, TokenConfigEvent,
};
use crate::storage::{
    add_total_locked, extend_instance_clamped, get_config, get_task, is_zero_hash,
    required_active_task_ttl, set_config, set_task, sub_total_locked, ACTIVE_TASK_BUFFER_LEDGERS,
    LEDGERS_PER_DAY, MIN_ACTIVE_TASK_TTL,
};
use crate::types::{
    ContractConfig, RefundReason, ReleaseReason, SettlementReason, TaskStatus, CONTRACT_VERSION,
    DISPUTE_ESCALATION_DELAY_SECS, MAX_ACCEPT_WINDOW_SECS, MAX_ALLOWED_TOKENS,
    MAX_DELIVERY_WINDOW_SECS, MAX_DISPUTES_PER_PARTY, MAX_PROOF_REVISIONS, MAX_REVIEW_WINDOW_SECS,
    MIN_ACCEPT_WINDOW_SECS, MIN_DELIVERY_WINDOW_SECS, MIN_REVIEW_WINDOW_SECS,
    RESUME_DELIVERY_GRACE_SECS, RESUME_REVIEW_GRACE_SECS,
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
        .rfind(|(addr, _, _)| addr == contract_id)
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

#[soroban_sdk::contract]
pub struct TrustlineDosToken;

#[soroban_sdk::contractimpl]
impl TrustlineDosToken {
    pub fn set_blocked_recipient(env: Env, blocked: Option<Address>) {
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "blocked"), &blocked);
    }

    pub fn mint(env: Env, to: Address, amount: i128) {
        let key = (Symbol::new(&env, "bal"), to);
        let prev: i128 = env.storage().instance().get(&key).unwrap_or(0);
        env.storage().instance().set(&key, &(prev + amount));
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage()
            .instance()
            .get(&(Symbol::new(&env, "bal"), id))
            .unwrap_or(0)
    }

    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        let blocked: Option<Address> = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "blocked"))
            .unwrap_or(None);
        if blocked.as_ref() == Some(&to) {
            panic!("missing trustline for recipient");
        }
        let from_key = (Symbol::new(&env, "bal"), from);
        let to_key = (Symbol::new(&env, "bal"), to);
        let from_bal: i128 = env.storage().instance().get(&from_key).unwrap_or(0);
        let to_bal: i128 = env.storage().instance().get(&to_key).unwrap_or(0);
        env.storage()
            .instance()
            .set(&from_key, &(from_bal - amount));
        env.storage().instance().set(&to_key, &(to_bal + amount));
    }
}

#[test]
fn test_dispute_freezes_all_release_and_timeout_paths() {
    let fx = TestFixture::new(true);
    let task_id = fx.fund_default(5_000_000);
    fx.client.accept_task(&task_id);
    fx.client.submit_work(&task_id, &fx.proof(7));

    assert_eq!(
        fx.client
            .try_raise_dispute(&task_id, &fx.alice, &fx.proof(0)),
        Err(Ok(EscrowError::EmptyHash))
    );
    assert_eq!(
        fx.client.try_raise_dispute(&task_id, &fx.arb, &fx.proof(9)),
        Err(Ok(EscrowError::Unauthorized))
    );

    fx.client.raise_dispute(&task_id, &fx.alice, &fx.proof(9));
    assert_eq!(fx.client.get_task(&task_id).status, TaskStatus::Disputed);

    assert_eq!(
        fx.client.try_raise_dispute(&task_id, &fx.bob, &fx.proof(8)),
        Err(Ok(EscrowError::TaskDisputed))
    );
    assert_eq!(
        fx.client.try_approve_task(&task_id, &None),
        Err(Ok(EscrowError::TaskDisputed))
    );
    assert_eq!(
        fx.client.try_submit_work(&task_id, &fx.proof(11)),
        Err(Ok(EscrowError::TaskDisputed))
    );
    assert_eq!(
        fx.client.try_claim_delivery_timeout(&task_id),
        Err(Ok(EscrowError::TaskDisputed))
    );
    assert_eq!(
        fx.client.try_claim_review_timeout(&task_id),
        Err(Ok(EscrowError::TaskDisputed))
    );

    // Post-deadline raise_dispute rejected
    let task2 = fx.fund_default(2_000_000);
    fx.client.accept_task(&task2);
    let dl2 = fx.client.get_task(&task2).delivery_deadline;
    fx.env.ledger().with_mut(|li| li.timestamp = dl2 + 1);
    assert_eq!(
        fx.client.try_raise_dispute(&task2, &fx.alice, &fx.proof(1)),
        Err(Ok(EscrowError::DeadlineExpired))
    );
}

#[test]
fn test_split_per_party_dispute_quotas() {
    let fx = TestFixture::new(true);
    let task_id = fx.fund_default(4_000_000);
    fx.client.accept_task(&task_id);

    for i in 1..=MAX_DISPUTES_PER_PARTY {
        fx.client
            .raise_dispute(&task_id, &fx.bob, &fx.proof(i as u8));
        fx.client.resolve_dispute(&task_id);
    }
    assert_eq!(
        fx.client.try_raise_dispute(&task_id, &fx.bob, &fx.proof(9)),
        Err(Ok(EscrowError::MaxDisputesReached))
    );

    // Client still has full 3-dispute quota untouched
    for i in 1..=MAX_DISPUTES_PER_PARTY {
        fx.client
            .raise_dispute(&task_id, &fx.alice, &fx.proof((10 + i) as u8));
        fx.client.resolve_dispute(&task_id);
    }
    assert_eq!(
        fx.client
            .try_raise_dispute(&task_id, &fx.alice, &fx.proof(99)),
        Err(Ok(EscrowError::MaxDisputesReached))
    );
    let task = fx.client.get_task(&task_id);
    assert_eq!(task.client_dispute_count, MAX_DISPUTES_PER_PARTY);
    assert_eq!(task.freelancer_dispute_count, MAX_DISPUTES_PER_PARTY);
}

#[test]
fn test_resolve_dispute_anti_griefing_accepted_clocks() {
    let fx = TestFixture::new(true);
    let now = fx.env.ledger().timestamp();
    let long_delivery = now + MIN_ACCEPT_WINDOW_SECS + 10 * 86_400;
    let task_id = fx.client.fund_task(
        &fx.alice,
        &fx.bob,
        &fx.token_id,
        &3_000_000,
        &(now + MIN_ACCEPT_WINDOW_SECS),
        &long_delivery,
        &MIN_REVIEW_WINDOW_SECS,
        &None,
    );
    fx.client.accept_task(&task_id);

    // Freelancer dispute + resolve must NOT extend delivery_deadline
    fx.client.raise_dispute(&task_id, &fx.bob, &fx.proof(1));
    fx.env.ledger().with_mut(|li| li.timestamp += 86_400);
    fx.client.resolve_dispute(&task_id);
    assert_eq!(
        fx.client.get_task(&task_id).delivery_deadline,
        long_delivery
    );

    // Client dispute + resolve after 20 days preserves unused delivery time
    let t_dispute = fx.env.ledger().timestamp();
    let unused = long_delivery - t_dispute;
    fx.client.raise_dispute(&task_id, &fx.alice, &fx.proof(2));
    fx.env.ledger().with_mut(|li| li.timestamp += 20 * 86_400);
    let t_res = fx.env.ledger().timestamp();
    fx.client.resolve_dispute(&task_id);
    let resumed = fx.client.get_task(&task_id);
    assert_eq!(resumed.status, TaskStatus::Accepted);
    assert_eq!(
        resumed.delivery_deadline,
        t_res + unused.max(RESUME_DELIVERY_GRACE_SECS)
    );
}

#[test]
fn test_resolve_dispute_submitted_preserves_remaining_review_secs() {
    let fx = TestFixture::new(true);
    let now = fx.env.ledger().timestamp();
    let task_id = fx.client.fund_task(
        &fx.alice,
        &fx.bob,
        &fx.token_id,
        &3_000_000,
        &(now + MIN_ACCEPT_WINDOW_SECS),
        &(now + MIN_ACCEPT_WINDOW_SECS + 86_400),
        &MAX_REVIEW_WINDOW_SECS,
        &None,
    );
    fx.client.accept_task(&task_id);
    fx.client.submit_work(&task_id, &fx.proof(5));
    fx.env.ledger().with_mut(|li| li.timestamp += 86_400);

    let before_freeze = fx.client.get_task(&task_id).review_deadline.unwrap();
    let t_dispute = fx.env.ledger().timestamp();
    let expected_remaining = before_freeze - t_dispute;

    fx.client.raise_dispute(&task_id, &fx.bob, &fx.proof(6));
    assert_eq!(
        fx.client.get_task(&task_id).remaining_review_secs,
        Some(expected_remaining)
    );

    fx.env.ledger().with_mut(|li| li.timestamp += 5 * 86_400);
    let t_res = fx.env.ledger().timestamp();
    fx.client.resolve_dispute(&task_id);
    let after_res = fx.client.get_task(&task_id);
    assert_eq!(after_res.status, TaskStatus::Submitted);
    assert_eq!(after_res.remaining_review_secs, None);
    assert_eq!(
        after_res.review_deadline,
        Some(t_res + expected_remaining.max(RESUME_REVIEW_GRACE_SECS))
    );
}

#[test]
fn test_mutual_settlement_nonce_and_frontrun_protection() {
    let fx = TestFixture::new(true);
    let task_id = fx.fund_default(10_000_000);
    fx.client.accept_task(&task_id);
    fx.client.raise_dispute(&task_id, &fx.alice, &fx.proof(4));

    assert_eq!(
        fx.client
            .try_propose_settlement(&task_id, &fx.alice, &6_000_000, &3_000_000),
        Err(Ok(EscrowError::InvalidSplit))
    );
    assert_eq!(
        fx.client
            .try_propose_settlement(&task_id, &fx.alice, &-1, &10_000_001),
        Err(Ok(EscrowError::InvalidSplit))
    );

    let n1 = fx
        .client
        .propose_settlement(&task_id, &fx.alice, &4_000_000, &6_000_000);
    assert_eq!(n1, 1);

    // Self-acceptance forbidden
    assert_eq!(
        fx.client
            .try_accept_settlement(&task_id, &fx.alice, &1, &4_000_000, &6_000_000),
        Err(Ok(EscrowError::Unauthorized))
    );

    // Front-run / stale expectation rejected
    let n2 = fx
        .client
        .propose_settlement(&task_id, &fx.alice, &9_000_000, &1_000_000);
    assert_eq!(n2, 2);
    assert_eq!(
        fx.client
            .try_accept_settlement(&task_id, &fx.bob, &1, &4_000_000, &6_000_000),
        Err(Ok(EscrowError::ProposalMismatch))
    );

    // Resolve and re-dispute: nonce must NOT reset
    fx.client.resolve_dispute(&task_id);
    fx.client.raise_dispute(&task_id, &fx.bob, &fx.proof(5));
    assert_eq!(
        fx.client
            .try_accept_settlement(&task_id, &fx.alice, &2, &9_000_000, &1_000_000),
        Err(Ok(EscrowError::NoActiveProposal))
    );

    let n3 = fx
        .client
        .propose_settlement(&task_id, &fx.bob, &3_000_000, &7_000_000);
    assert_eq!(n3, 3);
    fx.client
        .accept_settlement(&task_id, &fx.alice, &3, &3_000_000, &7_000_000);

    let settled = fx.client.get_task(&task_id);
    assert_eq!(settled.status, TaskStatus::Settled);
    assert_eq!(settled.client_payout, 3_000_000);
    assert_eq!(settled.freelancer_payout, 7_000_000);
    assert!(settled.disputed_by.is_some());

    assert_eq!(fx.client.claim_payout(&task_id, &fx.alice), 3_000_000);
    assert_eq!(fx.client.claim_payout(&task_id, &fx.bob), 7_000_000);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}

#[test]
fn test_refund_by_freelancer_all_allowed_states_and_pull_claim() {
    let fx = TestFixture::new(true);
    let alice_start = fx.token.balance(&fx.alice);

    let t1 = fx.fund_default(2_000_000);
    fx.client.accept_task(&t1);
    fx.client.refund_by_freelancer(&t1);

    let t2 = fx.fund_default(3_000_000);
    fx.client.accept_task(&t2);
    fx.client.submit_work(&t2, &fx.proof(2));
    fx.client.refund_by_freelancer(&t2);

    let t3 = fx.fund_default(4_000_000);
    fx.client.accept_task(&t3);
    fx.client.raise_dispute(&t3, &fx.alice, &fx.proof(3));
    fx.client.refund_by_freelancer(&t3);

    assert_eq!(fx.client.get_total_locked(&fx.token_id), 9_000_000);
    assert_eq!(fx.client.claim_payout(&t1, &fx.alice), 2_000_000);
    assert_eq!(fx.client.claim_payout(&t2, &fx.alice), 3_000_000);
    assert_eq!(fx.client.claim_payout(&t3, &fx.alice), 4_000_000);
    assert_eq!(
        fx.client.try_claim_payout(&t1, &fx.alice),
        Err(Ok(EscrowError::NothingToClaim))
    );
    assert_eq!(
        fx.client.try_claim_payout(&t1, &fx.bob),
        Err(Ok(EscrowError::NothingToClaim))
    );
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
    assert_eq!(fx.token.balance(&fx.alice), alice_start);
}

#[test]
fn test_arbitrate_dispute_delay_ruling_and_none_guard() {
    let fx = TestFixture::new(true);
    let (accept_dl, delivery_dl, review_win) = fx.default_deadlines();
    let no_arb_task = fx.client.fund_task(
        &fx.alice,
        &fx.bob,
        &fx.token_id,
        &2_000_000,
        &accept_dl,
        &delivery_dl,
        &review_win,
        &None,
    );
    fx.client.accept_task(&no_arb_task);
    fx.client
        .raise_dispute(&no_arb_task, &fx.alice, &fx.proof(1));
    assert_eq!(
        fx.client
            .try_arbitrate_dispute(&no_arb_task, &1_000_000, &1_000_000, &fx.proof(2)),
        Err(Ok(EscrowError::ArbitrationNotEnabled))
    );

    let arb_task = fx.fund_default(5_000_000);
    fx.client.accept_task(&arb_task);
    fx.client.raise_dispute(&arb_task, &fx.bob, &fx.proof(8));

    assert_eq!(
        fx.client
            .try_arbitrate_dispute(&arb_task, &2_000_000, &3_000_000, &fx.proof(0)),
        Err(Ok(EscrowError::EmptyHash))
    );
    assert_eq!(
        fx.client
            .try_arbitrate_dispute(&arb_task, &2_000_000, &3_000_000, &fx.proof(9)),
        Err(Ok(EscrowError::EscalationDelayNotElapsed))
    );

    fx.env
        .ledger()
        .with_mut(|li| li.timestamp += DISPUTE_ESCALATION_DELAY_SECS);
    let ruling = fx.proof(42);
    fx.client
        .arbitrate_dispute(&arb_task, &2_000_000, &3_000_000, &ruling);
    let settled = fx.client.get_task(&arb_task);
    assert_eq!(settled.status, TaskStatus::Settled);
    assert_eq!(settled.ruling_hash, Some(ruling));
    assert_eq!(fx.client.claim_payout(&arb_task, &fx.bob), 3_000_000);
    assert_eq!(fx.client.claim_payout(&arb_task, &fx.alice), 2_000_000);
}

#[test]
fn test_pull_claim_trustline_dos_protection() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = 1_700_000_000);

    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let dos_token_id = env.register(TrustlineDosToken, ());
    let dos_token = TrustlineDosTokenClient::new(&env, &dos_token_id);

    let mut allowed = Vec::new(&env);
    allowed.push_back(dos_token_id.clone());
    let escrow_id = env.register(GigPayEscrowV2, (None::<Address>, allowed, 1_000_000_i128));
    let escrow = GigPayEscrowV2Client::new(&env, &escrow_id);

    dos_token.mint(&alice, &10_000_000);
    let now = env.ledger().timestamp();
    let task_id = escrow.fund_task(
        &alice,
        &bob,
        &dos_token_id,
        &10_000_000,
        &(now + MIN_ACCEPT_WINDOW_SECS),
        &(now + MIN_ACCEPT_WINDOW_SECS + MIN_DELIVERY_WINDOW_SECS + 86_400),
        &MIN_REVIEW_WINDOW_SECS,
        &None,
    );
    escrow.accept_task(&task_id);
    escrow.raise_dispute(&task_id, &alice, &BytesN::from_array(&env, &[1u8; 32]));
    escrow.propose_settlement(&task_id, &alice, &4_000_000, &6_000_000);
    escrow.accept_settlement(&task_id, &bob, &1, &4_000_000, &6_000_000);

    // Simulate Alice missing a trustline: Bob must still pull his 60% share cleanly
    dos_token.set_blocked_recipient(&Some(alice.clone()));
    assert_eq!(escrow.claim_payout(&task_id, &bob), 6_000_000);
    assert_eq!(dos_token.balance(&bob), 6_000_000);
    assert_eq!(escrow.get_total_locked(&dos_token_id), 4_000_000);

    // Alice restores trustline and pulls her 40% share later
    dos_token.set_blocked_recipient(&None);
    assert_eq!(escrow.claim_payout(&task_id, &alice), 4_000_000);
    assert_eq!(dos_token.balance(&alice), 4_000_000);
    assert_eq!(escrow.get_total_locked(&dos_token_id), 0);
}

#[test]
fn test_unmocked_auth_matrix_disputes_settlement_and_claim() {
    let fx = TestFixture::new(false);
    fx.env.mock_all_auths();
    let t1 = fx.fund_default(5_000_000);
    fx.client.accept_task(&t1);
    fx.env.set_auths(&[]);

    // raise_dispute
    assert!(fx
        .client
        .try_raise_dispute(&t1, &fx.alice, &fx.proof(1))
        .is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "raise_dispute",
            args: (t1, fx.alice.clone(), fx.proof(1)).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.raise_dispute(&t1, &fx.alice, &fx.proof(1));

    // resolve_dispute: wrong party (bob) fails, disputer (alice) succeeds
    fx.env.set_auths(&[]);
    assert!(fx.client.try_resolve_dispute(&t1).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "resolve_dispute",
            args: (t1,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    assert!(fx.client.try_resolve_dispute(&t1).is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "resolve_dispute",
            args: (t1,).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client.resolve_dispute(&t1);

    // Re-dispute + propose_settlement + accept_settlement + arbitrate_dispute
    fx.env.mock_all_auths();
    fx.client.raise_dispute(&t1, &fx.bob, &fx.proof(2));
    fx.env.set_auths(&[]);
    assert!(fx
        .client
        .try_propose_settlement(&t1, &fx.bob, &2_000_000, &3_000_000)
        .is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.bob,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "propose_settlement",
            args: (t1, fx.bob.clone(), 2_000_000_i128, 3_000_000_i128).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client
        .propose_settlement(&t1, &fx.bob, &2_000_000, &3_000_000);

    fx.env.set_auths(&[]);
    assert!(fx
        .client
        .try_accept_settlement(&t1, &fx.alice, &1, &2_000_000, &3_000_000)
        .is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.alice,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "accept_settlement",
            args: (t1, fx.alice.clone(), 1u32, 2_000_000_i128, 3_000_000_i128).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client
        .accept_settlement(&t1, &fx.alice, &1, &2_000_000, &3_000_000);

    // Permissionless claim_payout requires zero auth, rejects non-party
    fx.env.set_auths(&[]);
    assert_eq!(
        fx.client.try_claim_payout(&t1, &fx.arb),
        Err(Ok(EscrowError::Unauthorized))
    );
    assert_eq!(fx.client.claim_payout(&t1, &fx.alice), 2_000_000);
    assert_eq!(fx.client.claim_payout(&t1, &fx.bob), 3_000_000);

    // arbitrate_dispute auth check
    fx.env.mock_all_auths();
    let t2 = fx.fund_default(4_000_000);
    fx.client.accept_task(&t2);
    fx.client.raise_dispute(&t2, &fx.alice, &fx.proof(3));
    fx.env
        .ledger()
        .with_mut(|li| li.timestamp += DISPUTE_ESCALATION_DELAY_SECS);
    fx.env.set_auths(&[]);
    assert!(fx
        .client
        .try_arbitrate_dispute(&t2, &1_000_000, &3_000_000, &fx.proof(4))
        .is_err());
    fx.env.mock_auths(&[MockAuth {
        address: &fx.arb,
        invoke: &MockAuthInvoke {
            contract: &fx.contract_id,
            fn_name: "arbitrate_dispute",
            args: (t2, 1_000_000_i128, 3_000_000_i128, fx.proof(4)).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.client
        .arbitrate_dispute(&t2, &1_000_000, &3_000_000, &fx.proof(4));
}

#[test]
fn test_config_admin_tokens_pause_and_two_step_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = 1_700_000_000);

    let admin1 = Address::generate(&env);
    let admin2 = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);
    let t_admin = Address::generate(&env);
    let tok1 = env
        .register_stellar_asset_contract_v2(t_admin.clone())
        .address();
    let tok2 = env.register_stellar_asset_contract_v2(t_admin).address();
    token::StellarAssetClient::new(&env, &tok1).mint(&alice, &10_000_000);

    let mut allowed = Vec::new(&env);
    allowed.push_back(tok1.clone());
    let contract_id = env.register(
        GigPayEscrowV2,
        (Some(admin1.clone()), allowed, 1_000_000_i128),
    );
    let client = GigPayEscrowV2Client::new(&env, &contract_id);

    // Fund active escrow before pause
    let now = env.ledger().timestamp();
    let t_id = client.fund_task(
        &alice,
        &bob,
        &tok1,
        &2_000_000,
        &(now + MIN_ACCEPT_WINDOW_SECS),
        &(now + MIN_ACCEPT_WINDOW_SECS + MIN_DELIVERY_WINDOW_SECS + 86_400),
        &MIN_REVIEW_WINDOW_SECS,
        &None,
    );

    // Pause blocks new fund_task, never blocks existing escrows
    client.set_funding_paused(&true);
    assert_eq!(
        client.try_fund_task(
            &alice,
            &bob,
            &tok1,
            &2_000_000,
            &(now + MIN_ACCEPT_WINDOW_SECS),
            &(now + MIN_ACCEPT_WINDOW_SECS + MIN_DELIVERY_WINDOW_SECS + 86_400),
            &MIN_REVIEW_WINDOW_SECS,
            &None,
        ),
        Err(Ok(EscrowError::FundingPaused))
    );
    client.accept_task(&t_id);
    client.refund_by_freelancer(&t_id);
    assert_eq!(client.claim_payout(&t_id, &alice), 2_000_000);
    client.set_funding_paused(&false);

    // Token allowlist controls
    assert_eq!(
        client.try_set_token_allowed(&contract_id, &true),
        Err(Ok(EscrowError::InvalidToken))
    );
    assert_eq!(
        client.try_set_token_allowed(&tok1, &false),
        Err(Ok(EscrowError::EmptyAllowlist))
    );
    client.set_token_allowed(&tok2, &true);
    assert_eq!(client.get_config().allowed_tokens.len(), 2);
    client.set_token_allowed(&tok1, &false);
    assert_eq!(client.get_config().allowed_tokens.len(), 1);

    // 2-step admin handover + renounce
    assert_eq!(
        client.try_propose_admin(&contract_id),
        Err(Ok(EscrowError::InvalidAdmin))
    );
    assert_eq!(
        client.try_accept_admin(),
        Err(Ok(EscrowError::PendingAdminMissing))
    );
    client.propose_admin(&admin2);
    client.accept_admin();
    assert_eq!(client.get_config().admin, Some(admin2));
    assert_eq!(client.get_config().pending_admin, None);

    client.renounce_admin();
    assert_eq!(client.get_config().admin, None);
    assert_eq!(
        client.try_set_funding_paused(&true),
        Err(Ok(EscrowError::Unauthorized))
    );
}

#[test]
fn test_admin_none_rejects_all_admin_calls() {
    let fx = TestFixture::new(true);
    assert_eq!(
        fx.client.try_set_token_allowed(&fx.token_id, &false),
        Err(Ok(EscrowError::Unauthorized))
    );
    assert_eq!(
        fx.client.try_set_funding_paused(&true),
        Err(Ok(EscrowError::Unauthorized))
    );
    assert_eq!(
        fx.client.try_propose_admin(&fx.alice),
        Err(Ok(EscrowError::Unauthorized))
    );
    assert_eq!(
        fx.client.try_accept_admin(),
        Err(Ok(EscrowError::PendingAdminMissing))
    );
    assert_eq!(
        fx.client.try_renounce_admin(),
        Err(Ok(EscrowError::Unauthorized))
    );
}

#[test]
fn test_dispute_and_settlement_event_topics_and_payloads() {
    let fx = TestFixture::new(true);
    let task_id = fx.fund_default(5_000_000);
    fx.client.accept_task(&task_id);
    let t_disp = fx.env.ledger().timestamp();
    fx.client.raise_dispute(&task_id, &fx.alice, &fx.proof(1));

    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "disputed").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskDisputedEvent {
            disputed_by: fx.alice.clone(),
            reason_hash: fx.proof(1),
            client_dispute_count: 1,
            freelancer_dispute_count: 0,
            disputed_at: t_disp,
        },
    );

    let before_dl = fx.client.get_task(&task_id).delivery_deadline;
    let expected_dl = t_disp + (before_dl - t_disp).max(RESUME_DELIVERY_GRACE_SECS);
    fx.client.resolve_dispute(&task_id);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "resolved").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskResolvedEvent {
            resolved_by: fx.alice.clone(),
            resumed_status: TaskStatus::Accepted,
            new_deadline: expected_dl,
            resolved_at: t_disp,
        },
    );

    fx.client.raise_dispute(&task_id, &fx.bob, &fx.proof(2));
    let n = fx
        .client
        .propose_settlement(&task_id, &fx.bob, &2_000_000, &3_000_000);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "proposed").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &SettlementProposedEvent {
            proposer: fx.bob.clone(),
            nonce: n,
            client_amount: 2_000_000,
            freelancer_amount: 3_000_000,
        },
    );

    fx.client
        .accept_settlement(&task_id, &fx.alice, &n, &2_000_000, &3_000_000);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "settled").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &TaskSettledEvent {
            reason: SettlementReason::MutualAgreement,
            client_amount: 2_000_000,
            freelancer_amount: 3_000_000,
            ruling_hash: None,
            settled_at: t_disp,
        },
    );

    fx.client.claim_payout(&task_id, &fx.alice);
    assert_contract_event(
        &fx.env,
        &fx.contract_id,
        vec![
            &fx.env,
            Symbol::new(&fx.env, "escrow").into_val(&fx.env),
            Symbol::new(&fx.env, "claimed").into_val(&fx.env),
            task_id.into_val(&fx.env),
        ],
        &PayoutClaimedEvent {
            recipient: fx.alice.clone(),
            amount: 2_000_000,
            remaining_client: 0,
            remaining_freelancer: 3_000_000,
        },
    );
}

#[test]
fn test_admin_event_topics_and_payloads() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let admin2 = Address::generate(&env);
    let t_admin = Address::generate(&env);
    let tok1 = env
        .register_stellar_asset_contract_v2(t_admin.clone())
        .address();
    let tok2 = env.register_stellar_asset_contract_v2(t_admin).address();

    let mut allowed = Vec::new(&env);
    allowed.push_back(tok1);
    let contract_id = env.register(
        GigPayEscrowV2,
        (Some(admin.clone()), allowed, 1_000_000_i128),
    );
    let client = GigPayEscrowV2Client::new(&env, &contract_id);

    client.set_token_allowed(&tok2, &true);
    assert_contract_event(
        &env,
        &contract_id,
        vec![
            &env,
            Symbol::new(&env, "escrow").into_val(&env),
            Symbol::new(&env, "tokens").into_val(&env),
            tok2.clone().into_val(&env),
        ],
        &TokenConfigEvent {
            token: tok2,
            allowed: true,
            updated_by: admin.clone(),
        },
    );

    client.set_funding_paused(&true);
    assert_contract_event(
        &env,
        &contract_id,
        vec![
            &env,
            Symbol::new(&env, "escrow").into_val(&env),
            Symbol::new(&env, "paused").into_val(&env),
        ],
        &PauseConfigEvent {
            paused: true,
            updated_by: admin.clone(),
        },
    );

    client.propose_admin(&admin2);
    assert_contract_event(
        &env,
        &contract_id,
        vec![
            &env,
            Symbol::new(&env, "escrow").into_val(&env),
            Symbol::new(&env, "admin").into_val(&env),
        ],
        &AdminConfigEvent {
            admin: Some(admin.clone()),
            pending_admin: Some(admin2),
            updated_by: admin,
        },
    );
}

#[test]
fn test_scale_300_persistent_escrows() {
    let fx = TestFixture::new(true);
    fx.env.cost_estimate().budget().reset_unlimited();

    let (accept_dl, delivery_dl, review_win) = fx.default_deadlines();
    let per_task = 1_000_000_i128;

    for _ in 0..300 {
        fx.client.fund_task(
            &fx.alice,
            &fx.bob,
            &fx.token_id,
            &per_task,
            &accept_dl,
            &delivery_dl,
            &review_win,
            &None,
        );
    }

    assert_eq!(fx.client.get_task_counter(), 300);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 300 * per_task);
    assert_eq!(fx.token.balance(&fx.contract_id), 300 * per_task);
    assert_eq!(fx.client.get_task(&1).id, 1);
    assert_eq!(fx.client.get_task(&150).id, 150);
    assert_eq!(fx.client.get_task(&300).id, 300);

    fx.client.accept_task(&1);
    fx.client.approve_task(&1, &None);
    fx.client.cancel_task(&300);
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 298 * per_task);
}

#[test]
fn test_claim_payout_cei_effects_precede_token_transfer() {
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

    hook_token.configure(&escrow_id, &false);
    hook_token.mint(&alice, &10_000_000);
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
    escrow.accept_task(&task_id);
    escrow.refund_by_freelancer(&task_id);
    assert_eq!(escrow.claim_payout(&task_id, &alice), 5_000_000);
    assert_eq!(escrow.get_total_locked(&hook_token_id), 0);
}

#[test]
fn test_dispute_settlement_and_refund_invalid_states() {
    let fx = TestFixture::new(true);
    let funded = fx.fund_default(2_000_000);
    assert_eq!(
        fx.client
            .try_raise_dispute(&funded, &fx.alice, &fx.proof(1)),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_resolve_dispute(&funded),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_refund_by_freelancer(&funded),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client
            .try_propose_settlement(&funded, &fx.alice, &1_000_000, &1_000_000),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client
            .try_accept_settlement(&funded, &fx.bob, &1, &1_000_000, &1_000_000),
        Err(Ok(EscrowError::InvalidState))
    );
    assert_eq!(
        fx.client.try_claim_payout(&funded, &fx.alice),
        Err(Ok(EscrowError::InvalidState))
    );
}

#[test]
fn test_arbitrate_dispute_100_percent_single_sided_payout() {
    let fx = TestFixture::new(true);
    let task_id = fx.fund_default(4_000_000);
    fx.client.accept_task(&task_id);
    fx.client.raise_dispute(&task_id, &fx.alice, &fx.proof(5));
    fx.env
        .ledger()
        .with_mut(|li| li.timestamp += DISPUTE_ESCALATION_DELAY_SECS);

    fx.client
        .arbitrate_dispute(&task_id, &4_000_000, &0, &fx.proof(6));
    assert_eq!(fx.client.claim_payout(&task_id, &fx.alice), 4_000_000);
    assert_eq!(
        fx.client.try_claim_payout(&task_id, &fx.bob),
        Err(Ok(EscrowError::NothingToClaim))
    );
    assert_eq!(fx.client.get_total_locked(&fx.token_id), 0);
}
