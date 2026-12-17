use soroban_sdk::{contracttype, Address, BytesN, Vec};

pub const CONTRACT_VERSION: u32 = 2;
pub const MAX_TASK_ID: u64 = i64::MAX as u64;
pub const MAX_ALLOWED_TOKENS: u32 = 16;
pub const MAX_DISPUTES_PER_PARTY: u32 = 3;
pub const MAX_PROOF_REVISIONS: u32 = 5;

pub const MIN_ACCEPT_WINDOW_SECS: u64 = 3_600;
pub const MAX_ACCEPT_WINDOW_SECS: u64 = 2_592_000;
pub const MIN_DELIVERY_WINDOW_SECS: u64 = 3_600;
pub const MAX_DELIVERY_WINDOW_SECS: u64 = 15_552_000;
pub const MIN_REVIEW_WINDOW_SECS: u64 = 259_200;
pub const MAX_REVIEW_WINDOW_SECS: u64 = 2_592_000;
pub const RESUME_DELIVERY_GRACE_SECS: u64 = 259_200;
pub const RESUME_REVIEW_GRACE_SECS: u64 = 259_200;
pub const DISPUTE_ESCALATION_DELAY_SECS: u64 = 259_200;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    TaskCounter,
    TotalLocked(Address),
    Task(u64),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractConfig {
    pub version: u32,
    pub admin: Option<Address>,
    pub pending_admin: Option<Address>,
    pub funding_paused: bool,
    pub min_escrow_amount: i128,
    pub allowed_tokens: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum TaskStatus {
    Funded = 0,
    Accepted = 1,
    Submitted = 2,
    Disputed = 3,
    Released = 4,
    Refunded = 5,
    Settled = 6,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ReleaseReason {
    ClientApproved = 0,
    ReviewTimeout = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RefundReason {
    Cancelled = 0,
    DeliveryTimeout = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SettlementReason {
    FreelancerRefund = 0,
    MutualAgreement = 1,
    ArbitrationRuling = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettlementProposal {
    pub proposer: Address,
    pub client_amount: i128,
    pub freelancer_amount: i128,
    pub nonce: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Task {
    pub id: u64,
    pub client: Address,
    pub freelancer: Address,
    pub arbitrator: Option<Address>,
    pub token: Address,
    pub amount: i128,
    pub status: TaskStatus,
    pub funded_at: u64,
    pub accept_deadline: u64,
    pub delivery_deadline: u64,
    pub review_window_secs: u64,
    pub accepted_at: Option<u64>,
    pub submitted_at: Option<u64>,
    pub review_deadline: Option<u64>,
    pub remaining_review_secs: Option<u64>,
    pub proof_hash: Option<BytesN<32>>,
    pub revision_count: u32,
    pub disputed_by: Option<Address>,
    pub disputed_at: Option<u64>,
    pub dispute_reason_hash: Option<BytesN<32>>,
    pub client_dispute_count: u32,
    pub freelancer_dispute_count: u32,
    pub proposal_nonce: u32,
    pub proposal_proposer: Option<Address>,
    pub proposal_client_amt: Option<i128>,
    pub proposal_fl_amt: Option<i128>,
    pub ruling_hash: Option<BytesN<32>>,
    pub client_payout: i128,
    pub freelancer_payout: i128,
    pub settled_at: Option<u64>,
}
