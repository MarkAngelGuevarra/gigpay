-- Sprint 2 D3.3: Additive Escrow v2 security hardening (Stellar Testnet).
-- Does not replace enforce_task_insert() or enforce_task_update() from D3.1. The new rules run as separate
-- BEFORE triggers on public.tasks. New constraints are NOT VALID, so legacy rows are not rechecked.
--   1. contract_id must be the published v1 or v2 Testnet escrow (or null for legacy v1 rows).
--   2. Testnet pilot is non-custodial two-party mode: no arbitrator_wallet on new tasks.
--   3. v2 rows can only become Refunded / Settled with a 64-hex transaction hash, and a Settled split
--      must be non-negative and add up exactly to the task amount in stroops.

-- 1. Supported escrow contracts only (fail closed).
alter table public.tasks drop constraint if exists tasks_contract_id_supported;
alter table public.tasks add constraint tasks_contract_id_supported
  check (
    contract_id is null
    or contract_id in (
      'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3',
      'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB'
    )
  ) not valid;

-- Payout columns can never be negative on any row.
alter table public.tasks drop constraint if exists tasks_payout_stroops_nonnegative;
alter table public.tasks add constraint tasks_payout_stroops_nonnegative
  check (
    (client_payout_stroops is null or client_payout_stroops >= 0)
    and (freelancer_payout_stroops is null or freelancer_payout_stroops >= 0)
  ) not valid;

-- 2. No arbitrator on new tasks during the Testnet pilot.
create or replace function public.enforce_task_v2_insert_hardening()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Service-role and maintenance writes without a signed-in user are unrestricted (same as D3.1).
  if auth.uid() is null then
    return new;
  end if;

  if new.arbitrator_wallet is not null then
    raise exception 'GigPay: the Testnet pilot does not allow an arbitrator on new escrows' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_task_v2_insert_hardening on public.tasks;
create trigger enforce_task_v2_insert_hardening
  before insert on public.tasks
  for each row execute function public.enforce_task_v2_insert_hardening();

-- 3. Terminal-state proof for v2 rows.
create or replace function public.enforce_task_v2_update_hardening()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  expected_stroops bigint;
begin
  if auth.uid() is null then
    return new;
  end if;

  -- Only rows bound to the exact Escrow v2 Testnet contract.
  if old.contract_id is distinct from 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB' then
    return new;
  end if;

  if new.status = 'Refunded' and old.status is distinct from 'Refunded' then
    if new.refund_tx_hash is null or new.refund_tx_hash !~ '^[0-9a-f]{64}$' then
      raise exception 'GigPay: a v2 refund requires the confirmed 64-hex refund transaction hash' using errcode = '42501';
    end if;
  end if;

  if new.status = 'Settled' and old.status is distinct from 'Settled' then
    if new.settlement_tx_hash is null or new.settlement_tx_hash !~ '^[0-9a-f]{64}$' then
      raise exception 'GigPay: a v2 settlement requires the confirmed 64-hex settlement transaction hash' using errcode = '42501';
    end if;

    expected_stroops := round(new.amount * 10000000)::bigint;
    if new.client_payout_stroops is null
       or new.freelancer_payout_stroops is null
       or new.client_payout_stroops < 0
       or new.freelancer_payout_stroops < 0
       or new.client_payout_stroops + new.freelancer_payout_stroops <> expected_stroops then
      raise exception 'GigPay: a v2 settlement split must be non-negative and add up to the escrow amount' using errcode = '42501';
    end if;
  end if;

  -- Already-settled rows: parties only zero out claimed sides (D3.1 guard), never below zero.
  if old.status = 'Settled'
     and ((new.client_payout_stroops is not null and new.client_payout_stroops < 0)
       or (new.freelancer_payout_stroops is not null and new.freelancer_payout_stroops < 0)) then
    raise exception 'GigPay: invalid settled payout update' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_task_v2_update_hardening on public.tasks;
create trigger enforce_task_v2_update_hardening
  before update on public.tasks
  for each row execute function public.enforce_task_v2_update_hardening();
