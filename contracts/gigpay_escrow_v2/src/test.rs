use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    Address, BytesN, Env, Vec,
};

use crate::errors::EscrowError;
use crate::storage::{
    add_total_locked, extend_instance_clamped, is_zero_hash, required_active_task_ttl,
    sub_total_locked, LEDGERS_PER_DAY, MIN_ACTIVE_TASK_TTL,
};
use crate::types::{CONTRACT_VERSION, MAX_ALLOWED_TOKENS};
use crate::{GigPayEscrowV2, GigPayEscrowV2Client};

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
