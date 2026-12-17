#![allow(dead_code)]

use soroban_sdk::{contracttype, symbol_short, Address, BytesN, Env};

use crate::types::{RefundReason, ReleaseReason, SettlementReason, TaskStatus};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskFundedEvent {
    pub client: Address,
    pub freelancer: Address,
    pub token: Address,
    pub amount: i128,
    pub funded_at: u64,
    pub accept_deadline: u64,
    pub delivery_deadline: u64,
    pub review_window_secs: u64,
    pub arbitrator: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskAcceptedEvent {
    pub freelancer: Address,
    pub accepted_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskSubmittedEvent {
    pub freelancer: Address,
    pub proof_hash: BytesN<32>,
    pub revision_count: u32,
    pub submitted_at: u64,
    pub review_deadline: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskDisputedEvent {
    pub disputed_by: Address,
    pub reason_hash: BytesN<32>,
    pub client_dispute_count: u32,
    pub freelancer_dispute_count: u32,
    pub disputed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskResolvedEvent {
    pub resolved_by: Address,
    pub resumed_status: TaskStatus,
    pub new_deadline: u64,
    pub resolved_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettlementProposedEvent {
    pub proposer: Address,
    pub nonce: u32,
    pub client_amount: i128,
    pub freelancer_amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskSettledEvent {
    pub reason: SettlementReason,
    pub client_amount: i128,
    pub freelancer_amount: i128,
    pub ruling_hash: Option<BytesN<32>>,
    pub settled_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskReleasedEvent {
    pub reason: ReleaseReason,
    pub freelancer: Address,
    pub amount: i128,
    pub proof_hash: Option<BytesN<32>>,
    pub settled_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskRefundedEvent {
    pub reason: RefundReason,
    pub client: Address,
    pub amount: i128,
    pub settled_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayoutClaimedEvent {
    pub recipient: Address,
    pub amount: i128,
    pub remaining_client: i128,
    pub remaining_freelancer: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenConfigEvent {
    pub token: Address,
    pub allowed: bool,
    pub updated_by: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PauseConfigEvent {
    pub paused: bool,
    pub updated_by: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminConfigEvent {
    pub admin: Option<Address>,
    pub pending_admin: Option<Address>,
    pub updated_by: Address,
}

pub fn publish_funded(env: &Env, task_id: u64, event: TaskFundedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("funded"), task_id),
        event,
    );
}

pub fn publish_accepted(env: &Env, task_id: u64, event: TaskAcceptedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("accepted"), task_id),
        event,
    );
}

pub fn publish_submitted(env: &Env, task_id: u64, event: TaskSubmittedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("submitted"), task_id),
        event,
    );
}

pub fn publish_disputed(env: &Env, task_id: u64, event: TaskDisputedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("disputed"), task_id),
        event,
    );
}

pub fn publish_resolved(env: &Env, task_id: u64, event: TaskResolvedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("resolved"), task_id),
        event,
    );
}

pub fn publish_proposed(env: &Env, task_id: u64, event: SettlementProposedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("proposed"), task_id),
        event,
    );
}

pub fn publish_settled(env: &Env, task_id: u64, event: TaskSettledEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("settled"), task_id),
        event,
    );
}

pub fn publish_released(env: &Env, task_id: u64, event: TaskReleasedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("released"), task_id),
        event,
    );
}

pub fn publish_refunded(env: &Env, task_id: u64, event: TaskRefundedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("refunded"), task_id),
        event,
    );
}

pub fn publish_claimed(env: &Env, task_id: u64, event: PayoutClaimedEvent) {
    env.events().publish(
        (symbol_short!("escrow"), symbol_short!("claimed"), task_id),
        event,
    );
}

pub fn publish_token_config(env: &Env, token: &Address, event: TokenConfigEvent) {
    env.events().publish(
        (
            symbol_short!("escrow"),
            symbol_short!("tokens"),
            token.clone(),
        ),
        event,
    );
}

pub fn publish_pause_config(env: &Env, event: PauseConfigEvent) {
    env.events()
        .publish((symbol_short!("escrow"), symbol_short!("paused")), event);
}

pub fn publish_admin_config(env: &Env, event: AdminConfigEvent) {
    env.events()
        .publish((symbol_short!("escrow"), symbol_short!("admin")), event);
}
