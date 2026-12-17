use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EscrowError {
    Unauthorized = 1,
    FundingPaused = 2,
    InvalidAmount = 3,
    AmountBelowMinimum = 4,
    SelfDealingNotAllowed = 5,
    InvalidPartyAddress = 6,
    TokenNotAllowed = 7,
    InvalidToken = 8,
    EmptyAllowlist = 9,
    TokenAllowlistFull = 10,
    InvalidAdmin = 11,
    PendingAdminMissing = 12,
    InvalidArbitrator = 13,
    InvalidDeadline = 14,
    InvalidReviewWindow = 15,
    CounterOverflow = 16,
    UnsupportedTokenBehavior = 17,
    TaskNotFound = 18,
    InvalidState = 19,
    TaskDisputed = 20,
    DeadlineExpired = 21,
    DeadlineNotReached = 22,
    MaxRevisionsReached = 23,
    ProofHashMismatch = 24,
    MaxDisputesReached = 25,
    InvalidSplit = 26,
    NoActiveProposal = 27,
    ProposalMismatch = 28,
    ArbitrationNotEnabled = 29,
    EscalationDelayNotElapsed = 30,
    NothingToClaim = 31,
    EmptyHash = 32,
}
