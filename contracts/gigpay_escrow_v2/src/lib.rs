#![no_std]
#![cfg_attr(
    not(test),
    deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)
)]

pub mod errors;
pub mod events;
pub mod storage;
pub mod types;

use soroban_sdk::{contract, contractimpl, Address, Env, Vec};

use crate::errors::EscrowError;
use crate::storage::{extend_instance_clamped, INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD};
use crate::types::{ContractConfig, Task, CONTRACT_VERSION, MAX_ALLOWED_TOKENS};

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
}

#[cfg(test)]
mod test;
