#![no_std]
#![allow(clippy::too_many_arguments)]
#![cfg_attr(
    not(test),
    deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)
)]

pub mod errors;
pub mod events;
pub mod storage;
pub mod types;

use soroban_sdk::{contract, contractimpl, token, Address, BytesN, Env, Vec};

use crate::errors::EscrowError;
use crate::events::{
    AdminConfigEvent, PauseConfigEvent, PayoutClaimedEvent, SettlementProposedEvent,
    TaskAcceptedEvent, TaskDisputedEvent, TaskFundedEvent, TaskRefundedEvent, TaskReleasedEvent,
    TaskResolvedEvent, TaskSettledEvent, TaskSubmittedEvent, TokenConfigEvent,
};
use crate::storage::{
    extend_instance_clamped, required_active_task_ttl, touch_active_task_ttl,
    touch_terminal_task_ttl, ACTIVE_TASK_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO,
    INSTANCE_TTL_THRESHOLD, MIN_ACTIVE_TASK_TTL,
};
use crate::types::{
    ContractConfig, RefundReason, ReleaseReason, SettlementReason, Task, TaskStatus,
    CONTRACT_VERSION, DISPUTE_ESCALATION_DELAY_SECS, MAX_ACCEPT_WINDOW_SECS, MAX_ALLOWED_TOKENS,
    MAX_DELIVERY_WINDOW_SECS, MAX_DISPUTES_PER_PARTY, MAX_PROOF_REVISIONS, MAX_REVIEW_WINDOW_SECS,
    MAX_TASK_ID, MIN_ACCEPT_WINDOW_SECS, MIN_DELIVERY_WINDOW_SECS, MIN_REVIEW_WINDOW_SECS,
    RESUME_DELIVERY_GRACE_SECS, RESUME_REVIEW_GRACE_SECS,
};

#[contract]
pub struct GigPayEscrowV2;

#[contractimpl]
impl GigPayEscrowV2 {
    pub fn __constructor(
        env: Env,
        admin: Option<Address>,
        allowed_tokens: Vec<Address>,
        min_escrow_amount: i128,
    ) -> Result<(), EscrowError> {
        if min_escrow_amount <= 0 {
            return Err(EscrowError::InvalidAmount);
        }

        let self_addr = env.current_contract_address();
        if let Some(ref admin_addr) = admin {
            if admin_addr == &self_addr {
                return Err(EscrowError::InvalidAdmin);
            }
        }

        if allowed_tokens.is_empty() {
            return Err(EscrowError::EmptyAllowlist);
        }

        let mut deduped: Vec<Address> = Vec::new(&env);
        for tok in allowed_tokens.iter() {
            if tok == self_addr {
                return Err(EscrowError::InvalidToken);
            }
            if !deduped.contains(&tok) {
                if deduped.len() >= MAX_ALLOWED_TOKENS {
                    return Err(EscrowError::TokenAllowlistFull);
                }
                storage::set_total_locked(&env, &tok, 0);
                deduped.push_back(tok);
            }
        }

        let config = ContractConfig {
            version: CONTRACT_VERSION,
            admin,
            pending_admin: None,
            funding_paused: false,
            min_escrow_amount,
            allowed_tokens: deduped,
        };

        storage::set_config(&env, &config);
        storage::set_task_counter(&env, 0);
        extend_instance_clamped(&env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
        Ok(())
    }

    pub fn fund_task(
        env: Env,
        client: Address,
        freelancer: Address,
        token: Address,
        amount: i128,
        accept_deadline: u64,
        delivery_deadline: u64,
        review_window_secs: u64,
        arbitrator: Option<Address>,
    ) -> Result<u64, EscrowError> {
        let config = storage::get_config(&env)?;
        if config.funding_paused {
            return Err(EscrowError::FundingPaused);
        }
        if amount <= 0 {
            return Err(EscrowError::InvalidAmount);
        }
        if amount < config.min_escrow_amount {
            return Err(EscrowError::AmountBelowMinimum);
        }
        if client == freelancer {
            return Err(EscrowError::SelfDealingNotAllowed);
        }

        let self_addr = env.current_contract_address();
        if client == self_addr || freelancer == self_addr {
            return Err(EscrowError::InvalidPartyAddress);
        }
        if !config.allowed_tokens.contains(&token) {
            return Err(EscrowError::TokenNotAllowed);
        }
        if let Some(ref arb) = arbitrator {
            if arb == &client || arb == &freelancer || arb == &self_addr {
                return Err(EscrowError::InvalidArbitrator);
            }
        }

        let now = env.ledger().timestamp();
        let min_accept = now.saturating_add(MIN_ACCEPT_WINDOW_SECS);
        let max_accept = now.saturating_add(MAX_ACCEPT_WINDOW_SECS);
        if accept_deadline < min_accept || accept_deadline > max_accept {
            return Err(EscrowError::InvalidDeadline);
        }

        let min_delivery = accept_deadline.saturating_add(MIN_DELIVERY_WINDOW_SECS);
        let max_delivery = now.saturating_add(MAX_DELIVERY_WINDOW_SECS);
        if delivery_deadline < min_delivery || delivery_deadline > max_delivery {
            return Err(EscrowError::InvalidDeadline);
        }

        if !(MIN_REVIEW_WINDOW_SECS..=MAX_REVIEW_WINDOW_SECS).contains(&review_window_secs) {
            return Err(EscrowError::InvalidReviewWindow);
        }

        let counter = storage::get_task_counter(&env);
        let next_id = counter
            .checked_add(1)
            .filter(|&id| id <= MAX_TASK_ID)
            .ok_or(EscrowError::CounterOverflow)?;

        client.require_auth();

        let token_client = token::Client::new(&env, &token);
        let bal_before = token_client.balance(&self_addr);

        storage::set_task_counter(&env, next_id);
        storage::add_total_locked(&env, &token, amount)?;

        let task = Task {
            id: next_id,
            client: client.clone(),
            freelancer: freelancer.clone(),
            arbitrator: arbitrator.clone(),
            token: token.clone(),
            amount,
            status: TaskStatus::Funded,
            funded_at: now,
            accept_deadline,
            delivery_deadline,
            review_window_secs,
            accepted_at: None,
            submitted_at: None,
            review_deadline: None,
            remaining_review_secs: None,
            proof_hash: None,
            revision_count: 0,
            disputed_by: None,
            disputed_at: None,
            dispute_reason_hash: None,
            client_dispute_count: 0,
            freelancer_dispute_count: 0,
            proposal_nonce: 0,
            proposal_proposer: None,
            proposal_client_amt: None,
            proposal_fl_amt: None,
            ruling_hash: None,
            client_payout: 0,
            freelancer_payout: 0,
            settled_at: None,
        };
        storage::set_task(&env, &task);

        let active_ttl =
            required_active_task_ttl(now, delivery_deadline.saturating_add(review_window_secs));
        touch_active_task_ttl(&env, next_id, active_ttl, active_ttl);

        events::publish_funded(
            &env,
            next_id,
            TaskFundedEvent {
                client: client.clone(),
                freelancer,
                token,
                amount,
                funded_at: now,
                accept_deadline,
                delivery_deadline,
                review_window_secs,
                arbitrator,
            },
        );

        token_client.transfer(&client, &self_addr, &amount);
        let bal_after = token_client.balance(&self_addr);
        if bal_after.checked_sub(bal_before) != Some(amount) {
            return Err(EscrowError::UnsupportedTokenBehavior);
        }

        Ok(next_id)
    }

    pub fn cancel_task(env: Env, task_id: u64) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status != TaskStatus::Funded {
            return Err(EscrowError::InvalidState);
        }

        task.client.require_auth();

        let now = env.ledger().timestamp();
        finalize_refund(&env, &mut task, RefundReason::Cancelled, now)
    }

    pub fn accept_task(env: Env, task_id: u64) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status != TaskStatus::Funded {
            return Err(EscrowError::InvalidState);
        }

        let now = env.ledger().timestamp();
        if now > task.accept_deadline {
            return Err(EscrowError::DeadlineExpired);
        }

        task.freelancer.require_auth();

        task.status = TaskStatus::Accepted;
        task.accepted_at = Some(now);
        storage::set_task(&env, &task);

        let active_ttl = required_active_task_ttl(
            now,
            task.delivery_deadline
                .saturating_add(task.review_window_secs),
        );
        touch_active_task_ttl(&env, task_id, ACTIVE_TASK_TTL_THRESHOLD, active_ttl);

        events::publish_accepted(
            &env,
            task_id,
            TaskAcceptedEvent {
                freelancer: task.freelancer.clone(),
                accepted_at: now,
            },
        );

        Ok(())
    }

    pub fn submit_work(env: Env, task_id: u64, proof_hash: BytesN<32>) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status == TaskStatus::Disputed {
            return Err(EscrowError::TaskDisputed);
        }
        if task.status != TaskStatus::Accepted && task.status != TaskStatus::Submitted {
            return Err(EscrowError::InvalidState);
        }
        if storage::is_zero_hash(&proof_hash) {
            return Err(EscrowError::EmptyHash);
        }

        let now = env.ledger().timestamp();
        if task.status == TaskStatus::Accepted {
            if now > task.delivery_deadline {
                return Err(EscrowError::DeadlineExpired);
            }
        } else {
            let review_deadline = task.review_deadline.ok_or(EscrowError::InvalidState)?;
            if now > review_deadline {
                return Err(EscrowError::DeadlineExpired);
            }
            if task.revision_count >= MAX_PROOF_REVISIONS {
                return Err(EscrowError::MaxRevisionsReached);
            }
        }

        task.freelancer.require_auth();

        let next_revision = task
            .revision_count
            .checked_add(1)
            .ok_or(EscrowError::MaxRevisionsReached)?;
        let review_deadline = now.saturating_add(task.review_window_secs);

        task.revision_count = next_revision;
        task.proof_hash = Some(proof_hash.clone());
        task.submitted_at = Some(now);
        task.review_deadline = Some(review_deadline);
        task.status = TaskStatus::Submitted;
        storage::set_task(&env, &task);

        let active_ttl = required_active_task_ttl(now, review_deadline);
        touch_active_task_ttl(&env, task_id, active_ttl, active_ttl);

        events::publish_submitted(
            &env,
            task_id,
            TaskSubmittedEvent {
                freelancer: task.freelancer.clone(),
                proof_hash,
                revision_count: next_revision,
                submitted_at: now,
                review_deadline,
            },
        );

        Ok(())
    }

    pub fn approve_task(
        env: Env,
        task_id: u64,
        expected_proof_hash: Option<BytesN<32>>,
    ) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status == TaskStatus::Disputed {
            return Err(EscrowError::TaskDisputed);
        }
        if task.status != TaskStatus::Accepted && task.status != TaskStatus::Submitted {
            return Err(EscrowError::InvalidState);
        }
        if expected_proof_hash.is_some() && task.proof_hash != expected_proof_hash {
            return Err(EscrowError::ProofHashMismatch);
        }

        task.client.require_auth();

        let now = env.ledger().timestamp();
        finalize_release(&env, &mut task, ReleaseReason::ClientApproved, now)
    }

    pub fn claim_delivery_timeout(env: Env, task_id: u64) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status == TaskStatus::Disputed {
            return Err(EscrowError::TaskDisputed);
        }
        if task.status != TaskStatus::Accepted {
            return Err(EscrowError::InvalidState);
        }

        let now = env.ledger().timestamp();
        if now <= task.delivery_deadline {
            return Err(EscrowError::DeadlineNotReached);
        }

        task.client.require_auth();

        finalize_refund(&env, &mut task, RefundReason::DeliveryTimeout, now)
    }

    pub fn claim_review_timeout(env: Env, task_id: u64) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status == TaskStatus::Disputed {
            return Err(EscrowError::TaskDisputed);
        }
        if task.status != TaskStatus::Submitted {
            return Err(EscrowError::InvalidState);
        }

        let review_deadline = task.review_deadline.ok_or(EscrowError::InvalidState)?;
        let now = env.ledger().timestamp();
        if now <= review_deadline {
            return Err(EscrowError::DeadlineNotReached);
        }

        task.freelancer.require_auth();

        finalize_release(&env, &mut task, ReleaseReason::ReviewTimeout, now)
    }

    pub fn raise_dispute(
        env: Env,
        task_id: u64,
        caller: Address,
        reason_hash: BytesN<32>,
    ) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status == TaskStatus::Disputed {
            return Err(EscrowError::TaskDisputed);
        }
        if task.status != TaskStatus::Accepted && task.status != TaskStatus::Submitted {
            return Err(EscrowError::InvalidState);
        }
        if storage::is_zero_hash(&reason_hash) {
            return Err(EscrowError::EmptyHash);
        }
        if caller != task.client && caller != task.freelancer {
            return Err(EscrowError::Unauthorized);
        }

        let now = env.ledger().timestamp();
        let remaining_review = if task.status == TaskStatus::Accepted {
            if now > task.delivery_deadline {
                return Err(EscrowError::DeadlineExpired);
            }
            None
        } else {
            let review_deadline = task.review_deadline.ok_or(EscrowError::InvalidState)?;
            if now > review_deadline {
                return Err(EscrowError::DeadlineExpired);
            }
            Some(review_deadline.saturating_sub(now))
        };

        let is_client = caller == task.client;
        let current_count = if is_client {
            task.client_dispute_count
        } else {
            task.freelancer_dispute_count
        };
        if current_count >= MAX_DISPUTES_PER_PARTY {
            return Err(EscrowError::MaxDisputesReached);
        }

        caller.require_auth();

        let next_count = current_count
            .checked_add(1)
            .ok_or(EscrowError::MaxDisputesReached)?;
        if is_client {
            task.client_dispute_count = next_count;
        } else {
            task.freelancer_dispute_count = next_count;
        }
        if let Some(rem) = remaining_review {
            task.remaining_review_secs = Some(rem);
        }

        task.status = TaskStatus::Disputed;
        task.disputed_by = Some(caller.clone());
        task.disputed_at = Some(now);
        task.dispute_reason_hash = Some(reason_hash.clone());
        task.proposal_proposer = None;
        task.proposal_client_amt = None;
        task.proposal_fl_amt = None;
        storage::set_task(&env, &task);

        touch_active_task_ttl(
            &env,
            task_id,
            ACTIVE_TASK_TTL_THRESHOLD,
            MIN_ACTIVE_TASK_TTL,
        );

        events::publish_disputed(
            &env,
            task_id,
            TaskDisputedEvent {
                disputed_by: caller,
                reason_hash,
                client_dispute_count: task.client_dispute_count,
                freelancer_dispute_count: task.freelancer_dispute_count,
                disputed_at: now,
            },
        );

        Ok(())
    }

    pub fn resolve_dispute(env: Env, task_id: u64) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status != TaskStatus::Disputed {
            return Err(EscrowError::InvalidState);
        }

        let disputer = task.disputed_by.clone().ok_or(EscrowError::InvalidState)?;
        let disputed_at = task.disputed_at.ok_or(EscrowError::InvalidState)?;
        disputer.require_auth();

        let now = env.ledger().timestamp();
        task.proposal_proposer = None;
        task.proposal_client_amt = None;
        task.proposal_fl_amt = None;
        task.disputed_by = None;
        task.disputed_at = None;
        task.dispute_reason_hash = None;

        let new_deadline = if task.proof_hash.is_none() {
            task.status = TaskStatus::Accepted;
            if disputer == task.client {
                let remaining_delivery = task.delivery_deadline.saturating_sub(disputed_at);
                task.delivery_deadline =
                    now.saturating_add(remaining_delivery.max(RESUME_DELIVERY_GRACE_SECS));
            }
            task.delivery_deadline
        } else {
            task.status = TaskStatus::Submitted;
            let remaining = task.remaining_review_secs.unwrap_or(0);
            task.remaining_review_secs = None;
            let resumed_review = now.saturating_add(remaining.max(RESUME_REVIEW_GRACE_SECS));
            task.review_deadline = Some(resumed_review);
            resumed_review
        };

        storage::set_task(&env, &task);

        let ttl_end = if task.status == TaskStatus::Accepted {
            new_deadline.saturating_add(task.review_window_secs)
        } else {
            new_deadline
        };
        let active_ttl = required_active_task_ttl(now, ttl_end);
        touch_active_task_ttl(&env, task_id, active_ttl, active_ttl);

        events::publish_resolved(
            &env,
            task_id,
            TaskResolvedEvent {
                resolved_by: disputer,
                resumed_status: task.status,
                new_deadline,
                resolved_at: now,
            },
        );

        Ok(())
    }

    pub fn refund_by_freelancer(env: Env, task_id: u64) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status != TaskStatus::Accepted
            && task.status != TaskStatus::Submitted
            && task.status != TaskStatus::Disputed
        {
            return Err(EscrowError::InvalidState);
        }

        task.freelancer.require_auth();

        let now = env.ledger().timestamp();
        let amount = task.amount;
        finalize_settlement(
            &env,
            &mut task,
            SettlementReason::FreelancerRefund,
            amount,
            0,
            None,
            now,
        )
    }

    pub fn propose_settlement(
        env: Env,
        task_id: u64,
        proposer: Address,
        client_amount: i128,
        freelancer_amount: i128,
    ) -> Result<u32, EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status != TaskStatus::Disputed {
            return Err(EscrowError::InvalidState);
        }
        if proposer != task.client && proposer != task.freelancer {
            return Err(EscrowError::Unauthorized);
        }
        if client_amount < 0
            || freelancer_amount < 0
            || client_amount.checked_add(freelancer_amount) != Some(task.amount)
        {
            return Err(EscrowError::InvalidSplit);
        }

        let next_nonce = task
            .proposal_nonce
            .checked_add(1)
            .ok_or(EscrowError::CounterOverflow)?;

        proposer.require_auth();

        task.proposal_nonce = next_nonce;
        task.proposal_proposer = Some(proposer.clone());
        task.proposal_client_amt = Some(client_amount);
        task.proposal_fl_amt = Some(freelancer_amount);
        storage::set_task(&env, &task);

        touch_active_task_ttl(
            &env,
            task_id,
            ACTIVE_TASK_TTL_THRESHOLD,
            MIN_ACTIVE_TASK_TTL,
        );

        events::publish_proposed(
            &env,
            task_id,
            SettlementProposedEvent {
                proposer,
                nonce: next_nonce,
                client_amount,
                freelancer_amount,
            },
        );

        Ok(next_nonce)
    }

    pub fn accept_settlement(
        env: Env,
        task_id: u64,
        acceptor: Address,
        expected_nonce: u32,
        expected_client_amount: i128,
        expected_freelancer_amount: i128,
    ) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status != TaskStatus::Disputed {
            return Err(EscrowError::InvalidState);
        }

        let proposer = task
            .proposal_proposer
            .clone()
            .ok_or(EscrowError::NoActiveProposal)?;
        let client_amt = task
            .proposal_client_amt
            .ok_or(EscrowError::NoActiveProposal)?;
        let fl_amt = task.proposal_fl_amt.ok_or(EscrowError::NoActiveProposal)?;

        if (acceptor != task.client && acceptor != task.freelancer) || acceptor == proposer {
            return Err(EscrowError::Unauthorized);
        }

        acceptor.require_auth();

        if task.proposal_nonce != expected_nonce
            || client_amt != expected_client_amount
            || fl_amt != expected_freelancer_amount
        {
            return Err(EscrowError::ProposalMismatch);
        }

        let now = env.ledger().timestamp();
        finalize_settlement(
            &env,
            &mut task,
            SettlementReason::MutualAgreement,
            client_amt,
            fl_amt,
            None,
            now,
        )
    }

    pub fn arbitrate_dispute(
        env: Env,
        task_id: u64,
        client_amount: i128,
        freelancer_amount: i128,
        ruling_hash: BytesN<32>,
    ) -> Result<(), EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        let arbitrator = task
            .arbitrator
            .clone()
            .ok_or(EscrowError::ArbitrationNotEnabled)?;
        if task.status != TaskStatus::Disputed {
            return Err(EscrowError::InvalidState);
        }
        if storage::is_zero_hash(&ruling_hash) {
            return Err(EscrowError::EmptyHash);
        }

        let disputed_at = task.disputed_at.ok_or(EscrowError::InvalidState)?;
        let now = env.ledger().timestamp();
        if now < disputed_at.saturating_add(DISPUTE_ESCALATION_DELAY_SECS) {
            return Err(EscrowError::EscalationDelayNotElapsed);
        }
        if client_amount < 0
            || freelancer_amount < 0
            || client_amount.checked_add(freelancer_amount) != Some(task.amount)
        {
            return Err(EscrowError::InvalidSplit);
        }

        arbitrator.require_auth();

        finalize_settlement(
            &env,
            &mut task,
            SettlementReason::ArbitrationRuling,
            client_amount,
            freelancer_amount,
            Some(ruling_hash),
            now,
        )
    }

    pub fn claim_payout(env: Env, task_id: u64, recipient: Address) -> Result<i128, EscrowError> {
        let mut task = storage::get_task(&env, task_id)?;
        if task.status != TaskStatus::Settled {
            return Err(EscrowError::InvalidState);
        }

        let is_client = recipient == task.client;
        let is_freelancer = recipient == task.freelancer;
        if !is_client && !is_freelancer {
            return Err(EscrowError::Unauthorized);
        }

        let payout = if is_client {
            task.client_payout
        } else {
            task.freelancer_payout
        };
        if payout <= 0 {
            return Err(EscrowError::NothingToClaim);
        }

        if is_client {
            task.client_payout = 0;
        } else {
            task.freelancer_payout = 0;
        }
        storage::set_task(&env, &task);
        storage::sub_total_locked(&env, &task.token, payout)?;

        if task.client_payout == 0 && task.freelancer_payout == 0 {
            touch_terminal_task_ttl(&env, task_id);
        } else {
            touch_active_task_ttl(
                &env,
                task_id,
                ACTIVE_TASK_TTL_THRESHOLD,
                MIN_ACTIVE_TASK_TTL,
            );
        }

        events::publish_claimed(
            &env,
            task_id,
            PayoutClaimedEvent {
                recipient: recipient.clone(),
                amount: payout,
                remaining_client: task.client_payout,
                remaining_freelancer: task.freelancer_payout,
            },
        );

        let self_addr = env.current_contract_address();
        token::Client::new(&env, &task.token).transfer(&self_addr, &recipient, &payout);
        Ok(payout)
    }

    pub fn get_config(env: Env) -> Result<ContractConfig, EscrowError> {
        storage::get_config(&env)
    }

    pub fn get_task_counter(env: Env) -> u64 {
        storage::get_task_counter(&env)
    }

    pub fn get_total_locked(env: Env, token: Address) -> i128 {
        storage::get_total_locked(&env, &token)
    }

    pub fn get_task(env: Env, task_id: u64) -> Result<Task, EscrowError> {
        storage::get_task(&env, task_id)
    }

    pub fn set_token_allowed(env: Env, token: Address, allowed: bool) -> Result<(), EscrowError> {
        let mut config = storage::get_config(&env)?;
        let admin = config.admin.clone().ok_or(EscrowError::Unauthorized)?;
        if token == env.current_contract_address() {
            return Err(EscrowError::InvalidToken);
        }

        admin.require_auth();

        if allowed {
            if !config.allowed_tokens.contains(&token) {
                if config.allowed_tokens.len() >= MAX_ALLOWED_TOKENS {
                    return Err(EscrowError::TokenAllowlistFull);
                }
                config.allowed_tokens.push_back(token.clone());
                storage::set_config(&env, &config);
            }
        } else if let Some(idx) = config.allowed_tokens.first_index_of(&token) {
            if config.allowed_tokens.len() <= 1 {
                return Err(EscrowError::EmptyAllowlist);
            }
            config.allowed_tokens.remove(idx);
            storage::set_config(&env, &config);
        }

        extend_instance_clamped(&env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
        events::publish_token_config(
            &env,
            &token,
            TokenConfigEvent {
                token: token.clone(),
                allowed,
                updated_by: admin,
            },
        );
        Ok(())
    }

    pub fn set_funding_paused(env: Env, paused: bool) -> Result<(), EscrowError> {
        let mut config = storage::get_config(&env)?;
        let admin = config.admin.clone().ok_or(EscrowError::Unauthorized)?;
        admin.require_auth();

        config.funding_paused = paused;
        storage::set_config(&env, &config);
        extend_instance_clamped(&env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);

        events::publish_pause_config(
            &env,
            PauseConfigEvent {
                paused,
                updated_by: admin,
            },
        );
        Ok(())
    }

    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), EscrowError> {
        let mut config = storage::get_config(&env)?;
        let admin = config.admin.clone().ok_or(EscrowError::Unauthorized)?;
        if new_admin == env.current_contract_address() {
            return Err(EscrowError::InvalidAdmin);
        }
        admin.require_auth();

        config.pending_admin = Some(new_admin.clone());
        storage::set_config(&env, &config);
        extend_instance_clamped(&env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);

        events::publish_admin_config(
            &env,
            AdminConfigEvent {
                admin: config.admin,
                pending_admin: config.pending_admin,
                updated_by: admin,
            },
        );
        Ok(())
    }

    pub fn accept_admin(env: Env) -> Result<(), EscrowError> {
        let mut config = storage::get_config(&env)?;
        let pending = config
            .pending_admin
            .clone()
            .ok_or(EscrowError::PendingAdminMissing)?;
        pending.require_auth();

        config.admin = Some(pending.clone());
        config.pending_admin = None;
        storage::set_config(&env, &config);
        extend_instance_clamped(&env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);

        events::publish_admin_config(
            &env,
            AdminConfigEvent {
                admin: config.admin,
                pending_admin: None,
                updated_by: pending,
            },
        );
        Ok(())
    }

    pub fn renounce_admin(env: Env) -> Result<(), EscrowError> {
        let mut config = storage::get_config(&env)?;
        let admin = config.admin.clone().ok_or(EscrowError::Unauthorized)?;
        admin.require_auth();

        config.admin = None;
        config.pending_admin = None;
        storage::set_config(&env, &config);
        extend_instance_clamped(&env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);

        events::publish_admin_config(
            &env,
            AdminConfigEvent {
                admin: None,
                pending_admin: None,
                updated_by: admin,
            },
        );
        Ok(())
    }
}

fn finalize_release(
    env: &Env,
    task: &mut Task,
    reason: ReleaseReason,
    now: u64,
) -> Result<(), EscrowError> {
    let proof_hash = task.proof_hash.clone();
    task.status = TaskStatus::Released;
    task.settled_at = Some(now);
    task.remaining_review_secs = None;
    storage::set_task(env, task);
    storage::sub_total_locked(env, &task.token, task.amount)?;
    touch_terminal_task_ttl(env, task.id);

    events::publish_released(
        env,
        task.id,
        TaskReleasedEvent {
            reason,
            freelancer: task.freelancer.clone(),
            amount: task.amount,
            proof_hash,
            settled_at: now,
        },
    );

    let self_addr = env.current_contract_address();
    token::Client::new(env, &task.token).transfer(&self_addr, &task.freelancer, &task.amount);
    Ok(())
}

fn finalize_refund(
    env: &Env,
    task: &mut Task,
    reason: RefundReason,
    now: u64,
) -> Result<(), EscrowError> {
    task.status = TaskStatus::Refunded;
    task.settled_at = Some(now);
    storage::set_task(env, task);
    storage::sub_total_locked(env, &task.token, task.amount)?;
    touch_terminal_task_ttl(env, task.id);

    events::publish_refunded(
        env,
        task.id,
        TaskRefundedEvent {
            reason,
            client: task.client.clone(),
            amount: task.amount,
            settled_at: now,
        },
    );

    let self_addr = env.current_contract_address();
    token::Client::new(env, &task.token).transfer(&self_addr, &task.client, &task.amount);
    Ok(())
}

fn finalize_settlement(
    env: &Env,
    task: &mut Task,
    reason: SettlementReason,
    client_amount: i128,
    freelancer_amount: i128,
    ruling_hash: Option<BytesN<32>>,
    now: u64,
) -> Result<(), EscrowError> {
    task.status = TaskStatus::Settled;
    task.client_payout = client_amount;
    task.freelancer_payout = freelancer_amount;
    task.ruling_hash = ruling_hash.clone();
    task.settled_at = Some(now);
    task.proposal_proposer = None;
    task.proposal_client_amt = None;
    task.proposal_fl_amt = None;
    task.remaining_review_secs = None;
    storage::set_task(env, task);

    touch_active_task_ttl(env, task.id, ACTIVE_TASK_TTL_THRESHOLD, MIN_ACTIVE_TASK_TTL);

    events::publish_settled(
        env,
        task.id,
        TaskSettledEvent {
            reason,
            client_amount,
            freelancer_amount,
            ruling_hash,
            settled_at: now,
        },
    );

    Ok(())
}

#[cfg(test)]
mod test;
