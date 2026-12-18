#![allow(dead_code)]

use soroban_sdk::{Address, BytesN, Env};

use crate::errors::EscrowError;
use crate::types::{ContractConfig, DataKey, Task};

pub const SECONDS_PER_LEDGER: u64 = 5;
pub const LEDGERS_PER_DAY: u32 = 17_280;

pub const INSTANCE_TTL_THRESHOLD: u32 = 14 * LEDGERS_PER_DAY;
pub const INSTANCE_TTL_EXTEND_TO: u32 = 60 * LEDGERS_PER_DAY;

pub const MIN_ACTIVE_TASK_TTL: u32 = 30 * LEDGERS_PER_DAY;
pub const ACTIVE_TASK_TTL_THRESHOLD: u32 = 14 * LEDGERS_PER_DAY;
pub const ACTIVE_TASK_BUFFER_LEDGERS: u32 = 14 * LEDGERS_PER_DAY;
pub const TERMINAL_TASK_TTL_FLOOR: u32 = 14 * LEDGERS_PER_DAY;

pub fn extend_instance_clamped(env: &Env, threshold: u32, target: u32) {
    let max_ttl = env.storage().max_ttl();
    let extend_to = target.min(max_ttl);
    let clamped_threshold = threshold.min(extend_to);
    env.storage()
        .instance()
        .extend_ttl(clamped_threshold, extend_to);
}

pub fn extend_task_clamped(env: &Env, key: &DataKey, threshold: u32, target: u32) {
    let max_ttl = env.storage().max_ttl();
    let extend_to = target.min(max_ttl);
    let clamped_threshold = threshold.min(extend_to);
    env.storage()
        .persistent()
        .extend_ttl(key, clamped_threshold, extend_to);
}

pub fn required_active_task_ttl(now: u64, end_timestamp: u64) -> u32 {
    let remaining_secs = end_timestamp.saturating_sub(now);
    let remaining_ledgers = (remaining_secs / SECONDS_PER_LEDGER).min(u32::MAX as u64) as u32;
    remaining_ledgers
        .saturating_add(ACTIVE_TASK_BUFFER_LEDGERS)
        .max(MIN_ACTIVE_TASK_TTL)
}

pub fn touch_active_task_ttl(env: &Env, task_id: u64, threshold: u32, target: u32) {
    extend_instance_clamped(env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    extend_task_clamped(env, &DataKey::Task(task_id), threshold, target);
}

pub fn touch_terminal_task_ttl(env: &Env, task_id: u64) {
    extend_instance_clamped(env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    extend_task_clamped(
        env,
        &DataKey::Task(task_id),
        TERMINAL_TASK_TTL_FLOOR,
        TERMINAL_TASK_TTL_FLOOR,
    );
}

pub fn get_config(env: &Env) -> Result<ContractConfig, EscrowError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(EscrowError::InvalidState)
}

pub fn set_config(env: &Env, config: &ContractConfig) {
    env.storage().instance().set(&DataKey::Config, config);
}

pub fn get_task_counter(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::TaskCounter)
        .unwrap_or(0)
}

pub fn set_task_counter(env: &Env, counter: u64) {
    env.storage()
        .instance()
        .set(&DataKey::TaskCounter, &counter);
}

pub fn get_total_locked(env: &Env, token: &Address) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::TotalLocked(token.clone()))
        .unwrap_or(0)
}

pub fn set_total_locked(env: &Env, token: &Address, amount: i128) {
    env.storage()
        .instance()
        .set(&DataKey::TotalLocked(token.clone()), &amount);
}

pub fn add_total_locked(env: &Env, token: &Address, delta: i128) -> Result<i128, EscrowError> {
    if delta <= 0 {
        return Err(EscrowError::InvalidAmount);
    }
    let next = get_total_locked(env, token)
        .checked_add(delta)
        .ok_or(EscrowError::InvalidAmount)?;
    set_total_locked(env, token, next);
    Ok(next)
}

pub fn sub_total_locked(env: &Env, token: &Address, delta: i128) -> Result<i128, EscrowError> {
    if delta <= 0 {
        return Err(EscrowError::InvalidAmount);
    }
    let next = get_total_locked(env, token)
        .checked_sub(delta)
        .ok_or(EscrowError::InvalidState)?;
    if next < 0 {
        return Err(EscrowError::InvalidState);
    }
    set_total_locked(env, token, next);
    Ok(next)
}

pub fn get_task(env: &Env, task_id: u64) -> Result<Task, EscrowError> {
    env.storage()
        .persistent()
        .get(&DataKey::Task(task_id))
        .ok_or(EscrowError::TaskNotFound)
}

pub fn set_task(env: &Env, task: &Task) {
    env.storage()
        .persistent()
        .set(&DataKey::Task(task.id), task);
}

pub fn is_zero_hash(hash: &BytesN<32>) -> bool {
    hash.to_array() == [0u8; 32]
}
