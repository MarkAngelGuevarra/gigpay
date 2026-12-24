-- Sprint 2 D3.1: Additive Escrow v2 columns, constraints, and dual-contract (v1 + v2) guards.
-- Legacy v1 rows (contract_id IS NULL or CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3)
-- retain identical v1 transition rules. Escrow v2 rows support cancel/timeout refunds, dual-party
-- on-chain disputes, disputer-only resolution, voluntary refunds, split proposals, and pull claims.

-- 1. Additive nullable v2 columns on public.tasks
alter table public.tasks add column if not exists accept_deadline timestamptz;
alter table public.tasks add column if not exists delivery_deadline timestamptz;
alter table public.tasks add column if not exists review_window_secs bigint;
alter table public.tasks add column if not exists review_deadline timestamptz;
alter table public.tasks add column if not exists proof_hash text;
alter table public.tasks add column if not exists dispute_reason_hash text;
alter table public.tasks add column if not exists disputed_by_wallet text;
alter table public.tasks add column if not exists arbitrator_wallet text;
alter table public.tasks add column if not exists refund_tx_hash text;
alter table public.tasks add column if not exists settlement_tx_hash text;
alter table public.tasks add column if not exists client_payout_stroops bigint;
alter table public.tasks add column if not exists freelancer_payout_stroops bigint;
alter table public.tasks add column if not exists proposal_nonce integer;
alter table public.tasks add column if not exists proposal_proposer text;
alter table public.tasks add column if not exists proposal_client_amount numeric;
alter table public.tasks add column if not exists proposal_freelancer_amount numeric;

-- 2. Widen status + task_id constraints and harden hash/URL constraints (NOT VALID preserves legacy rows)
alter table public.tasks drop constraint if exists tasks_status_valid;
alter table public.tasks add constraint tasks_status_valid
  check (status in (
    'Confirming', 'Failed', 'Available', 'In Progress', 'Under Review',
    'Disputed', 'Completed', 'Paid', 'Refunded', 'Settled'
  )) not valid;

alter table public.tasks drop constraint if exists tasks_on_chain_task_id_u32;
alter table public.tasks drop constraint if exists tasks_on_chain_task_id_positive;
alter table public.tasks add constraint tasks_on_chain_task_id_positive
  check (on_chain_task_id is null or on_chain_task_id >= 1) not valid;

alter table public.tasks drop constraint if exists tasks_arbitrator_wallet_stellar;
alter table public.tasks add constraint tasks_arbitrator_wallet_stellar
  check (arbitrator_wallet is null or arbitrator_wallet ~ '^G[A-Z2-7]{55}$') not valid;

alter table public.tasks drop constraint if exists tasks_disputed_by_wallet_stellar;
alter table public.tasks add constraint tasks_disputed_by_wallet_stellar
  check (disputed_by_wallet is null or disputed_by_wallet ~ '^G[A-Z2-7]{55}$') not valid;

alter table public.tasks drop constraint if exists tasks_proof_hash_hex;
alter table public.tasks add constraint tasks_proof_hash_hex
  check (proof_hash is null or proof_hash ~ '^[0-9a-f]{64}$') not valid;

alter table public.tasks drop constraint if exists tasks_dispute_reason_hash_hex;
alter table public.tasks add constraint tasks_dispute_reason_hash_hex
  check (dispute_reason_hash is null or dispute_reason_hash ~ '^[0-9a-f]{64}$') not valid;

alter table public.tasks drop constraint if exists tasks_refund_tx_hash_hex;
alter table public.tasks add constraint tasks_refund_tx_hash_hex
  check (refund_tx_hash is null or refund_tx_hash ~ '^[0-9a-f]{64}$') not valid;

alter table public.tasks drop constraint if exists tasks_settlement_tx_hash_hex;
alter table public.tasks add constraint tasks_settlement_tx_hash_hex
  check (settlement_tx_hash is null or settlement_tx_hash ~ '^[0-9a-f]{64}$') not valid;

-- Pin explorer_url to Stellar Expert / Stellar Lab (or localhost dev) to block phishing URLs.
alter table public.tasks drop constraint if exists tasks_explorer_url_https;
alter table public.tasks add constraint tasks_explorer_url_https
  check (
    explorer_url is null
    or explorer_url ~* '^https://(stellar\.expert|lab\.stellar\.org)/[^[:space:]]+$'
    or explorer_url ~* '^http://(localhost|127\.0\.0\.1)(:[0-9]+)?/[^[:space:]]*$'
  ) not valid;

-- Prevent javascript:/data: XSS schemes in profiles.portfolio_url.
alter table public.profiles drop constraint if exists profiles_portfolio_url_https;
alter table public.profiles add constraint profiles_portfolio_url_https
  check (
    portfolio_url is null
    or btrim(portfolio_url) = ''
    or portfolio_url ~* '^https://[^[:space:]]+$'
  ) not valid;

-- Prevent duplicate DB rows replaying the same (contract_id, on_chain_task_id).
create unique index if not exists tasks_contract_on_chain_id_unique
  on public.tasks (contract_id, on_chain_task_id)
  where contract_id is not null and on_chain_task_id is not null;

-- 3. Update enforce_task_insert() to allow initial v2 deadline/arbitrator fields while blocking terminal/dispute/proof pre-fills
create or replace function public.enforce_task_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return new;
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = uid and p.role = 'client'
  ) then
    raise exception 'GigPay: only client accounts can create tasks' using errcode = '42501';
  end if;

  if new.client_id is distinct from uid
     or new.status not in ('Confirming', 'Available')
     or new.freelancer_id is not null
     or new.release_tx_hash is not null
     or new.refund_tx_hash is not null
     or new.settlement_tx_hash is not null
     or new.completed_at is not null
     or new.disputed_at is not null
     or new.disputed_by is not null
     or new.disputed_by_wallet is not null
     or new.dispute_reason is not null
     or new.dispute_reason_hash is not null
     or new.dispute_resolved_at is not null
     or new.proof_hash is not null
     or new.proposal_nonce is not null
     or new.proposal_proposer is not null
     or new.proposal_client_amount is not null
     or new.proposal_freelancer_amount is not null
     or new.client_payout_stroops is not null
     or new.freelancer_payout_stroops is not null
     or coalesce(new.proof_attached, false)
     or new.submitted_at is not null
     or new.github_pr_url is not null
     or new.doc_url is not null
     or new.loom_url is not null
     or new.submission_notes is not null
     or (new.client_wallet is not null and new.freelancer_wallet is not null and new.client_wallet = new.freelancer_wallet)
     or (new.arbitrator_wallet is not null and (new.arbitrator_wallet = new.client_wallet or new.arbitrator_wallet = new.freelancer_wallet)) then
    raise exception 'GigPay: invalid initial escrow task fields' using errcode = '42501';
  end if;

  return new;
end;
$$;

-- 4. Update enforce_task_update() with strict v1 preservation + full v2 transition guards
create or replace function public.enforce_task_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  is_client_role boolean := false;
  is_freelancer_role boolean := false;
  is_v2 boolean := (
    old.contract_id is not null
    and old.contract_id <> 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3'
  );
begin
  -- Service-role and maintenance writes without a signed-in user are unrestricted.
  if uid is null then
    return new;
  end if;

  -- Immutable identity, price, and write-once escrow bindings.
  if new.id is distinct from old.id
     or new.client_id is distinct from old.client_id
     or new.amount is distinct from old.amount
     or new.created_at is distinct from old.created_at
     or (old.on_chain_task_id is not null and new.on_chain_task_id is distinct from old.on_chain_task_id)
     or (old.client_wallet is not null and new.client_wallet is distinct from old.client_wallet)
     or (old.freelancer_wallet is not null and new.freelancer_wallet is distinct from old.freelancer_wallet)
     or (old.tx_hash is not null and new.tx_hash is distinct from old.tx_hash)
     or (old.contract_id is not null and new.contract_id is distinct from old.contract_id)
     or (old.release_tx_hash is not null and new.release_tx_hash is distinct from old.release_tx_hash)
     or (old.refund_tx_hash is not null and new.refund_tx_hash is distinct from old.refund_tx_hash)
     or (old.settlement_tx_hash is not null and new.settlement_tx_hash is distinct from old.settlement_tx_hash)
     or (old.completed_at is not null and new.completed_at is distinct from old.completed_at)
     or (old.accept_deadline is not null and new.accept_deadline is distinct from old.accept_deadline)
     or (old.review_window_secs is not null and new.review_window_secs is distinct from old.review_window_secs)
     or (old.arbitrator_wallet is not null and new.arbitrator_wallet is distinct from old.arbitrator_wallet) then
    raise exception 'GigPay: escrow fields cannot be changed' using errcode = '42501';
  end if;

  -- Terminal states (Completed, Paid, Refunded, Settled) are immutable.
  -- Exception 1: assigned freelancer may attach initial proof once on Completed/Paid if missing.
  -- Exception 2: on v2 Settled rows, parties may zero out their claimed payout_stroops column.
  if old.status in ('Completed', 'Paid', 'Refunded', 'Settled') then
    if old.status in ('Completed', 'Paid') and uid = old.freelancer_id and new.status = 'Under Review' then
      new.status := old.status;
    elsif new.status is distinct from old.status then
      raise exception 'GigPay: a released task cannot change status' using errcode = '42501';
    end if;

    if new.title is distinct from old.title
       or new.dispute_reason is distinct from old.dispute_reason
       or new.disputed_at is distinct from old.disputed_at
       or new.disputed_by is distinct from old.disputed_by
       or new.dispute_resolved_at is distinct from old.dispute_resolved_at then
      raise exception 'GigPay: completed task metadata cannot be altered' using errcode = '42501';
    end if;

    if old.status = 'Refunded' then
      if new.github_pr_url is distinct from old.github_pr_url
         or new.doc_url is distinct from old.doc_url
         or new.loom_url is distinct from old.loom_url
         or new.submission_notes is distinct from old.submission_notes then
        raise exception 'GigPay: refunded task cannot be modified' using errcode = '42501';
      end if;
      return new;
    end if;

    if old.status = 'Settled' then
      if (new.client_payout_stroops is not null and new.client_payout_stroops < 0)
         or (new.freelancer_payout_stroops is not null and new.freelancer_payout_stroops < 0)
         or (old.client_payout_stroops is not null and new.client_payout_stroops > old.client_payout_stroops)
         or (old.freelancer_payout_stroops is not null and new.freelancer_payout_stroops > old.freelancer_payout_stroops) then
        raise exception 'GigPay: invalid settled payout update' using errcode = '42501';
      end if;
      return new;
    end if;

    if uid is distinct from old.client_id and coalesce(old.proof_attached, false) then
      if new.github_pr_url is distinct from old.github_pr_url
         or new.doc_url is distinct from old.doc_url
         or new.loom_url is distinct from old.loom_url
         or new.submission_notes is distinct from old.submission_notes
         or new.submitted_at is distinct from old.submitted_at
         or new.proof_attached is distinct from old.proof_attached then
        raise exception 'GigPay: proof of a completed task cannot be overwritten' using errcode = '42501';
      end if;
    end if;
  end if;

  -- Client owner path.
  if old.client_id is not null and uid = old.client_id then
    select (p.role = 'client') into is_client_role from public.profiles p where p.id = uid;
    if not coalesce(is_client_role, false) then
      raise exception 'GigPay: client role required to manage escrow' using errcode = '42501';
    end if;

    if new.freelancer_id is distinct from old.freelancer_id
       or new.freelancer_id = old.client_id then
      raise exception 'GigPay: the assigned freelancer cannot be changed' using errcode = '42501';
    end if;

    -- Client cannot alter freelancer deliverables or proof fields.
    if new.github_pr_url is distinct from old.github_pr_url
       or new.doc_url is distinct from old.doc_url
       or new.loom_url is distinct from old.loom_url
       or new.submission_notes is distinct from old.submission_notes
       or new.submitted_at is distinct from old.submitted_at
       or new.proof_attached is distinct from old.proof_attached
       or new.proof_hash is distinct from old.proof_hash then
      raise exception 'GigPay: client cannot alter freelancer proof' using errcode = '42501';
    end if;

    if old.status = 'Confirming' and new.status not in ('Confirming', 'Available', 'Failed') then
      raise exception 'GigPay: confirming escrow can only become Available or Failed' using errcode = '42501';
    elsif old.status = 'Failed' and new.status not in ('Failed', 'Available') then
      raise exception 'GigPay: failed escrow cannot advance directly' using errcode = '42501';
    elsif old.status = 'Available' then
      if is_v2 then
        if new.status not in ('Available', 'Refunded') then
          raise exception 'GigPay: v2 available escrow can only be cancelled to Refunded by client' using errcode = '42501';
        end if;
      elsif new.status <> 'Available' then
        raise exception 'GigPay: client cannot bypass freelancer acceptance' using errcode = '42501';
      end if;
    elsif old.status = 'Disputed' then
      if new.status in ('Completed', 'Paid') then
        raise exception 'GigPay: resolve the dispute before releasing payment' using errcode = '42501';
      elsif is_v2 and new.status = 'Settled' then
        -- v2 mutual settlement accepted by client
        null;
      elsif new.status in ('In Progress', 'Under Review') then
        if is_v2 and (old.disputed_by is not null or old.disputed_by_wallet is not null)
           and coalesce(old.disputed_by::text, '') <> uid::text
           and (old.client_wallet is null or coalesce(old.disputed_by_wallet, old.disputed_by::text, '') <> old.client_wallet) then
          raise exception 'GigPay: only the party who raised the dispute can resolve it' using errcode = '42501';
        end if;
        if new.dispute_resolved_at is null
           or (old.disputed_at is not null and new.dispute_resolved_at <= old.disputed_at) then
          raise exception 'GigPay: dispute resolution timestamp must follow dispute time' using errcode = '42501';
        end if;
      elsif new.status <> 'Disputed' then
        raise exception 'GigPay: invalid status transition from Disputed' using errcode = '42501';
      end if;
    elsif old.status = 'In Progress' then
      if is_v2 then
        if new.status not in ('In Progress', 'Under Review', 'Disputed', 'Completed', 'Paid', 'Refunded') then
          raise exception 'GigPay: invalid client status transition' using errcode = '42501';
        end if;
      elsif new.status not in ('In Progress', 'Under Review', 'Disputed', 'Completed', 'Paid') then
        raise exception 'GigPay: invalid client status transition' using errcode = '42501';
      end if;
    elsif old.status = 'Under Review'
       and new.status not in ('In Progress', 'Under Review', 'Disputed', 'Completed', 'Paid') then
      raise exception 'GigPay: invalid client status transition' using errcode = '42501';
    end if;

    return new;
  end if;

  -- Freelancer path.
  select (p.role = 'freelancer') into is_freelancer_role from public.profiles p where p.id = uid;
  if not coalesce(is_freelancer_role, false) then
    raise exception 'GigPay: freelancer role required for task actions' using errcode = '42501';
  end if;

  -- Freelancers cannot alter task title or populate/change escrow metadata fields even if null.
  if new.title is distinct from old.title
     or new.on_chain_task_id is distinct from old.on_chain_task_id
     or new.client_wallet is distinct from old.client_wallet
     or new.freelancer_wallet is distinct from old.freelancer_wallet
     or new.tx_hash is distinct from old.tx_hash
     or new.contract_id is distinct from old.contract_id
     or new.explorer_url is distinct from old.explorer_url then
    raise exception 'GigPay: only the client can update escrow metadata' using errcode = '42501';
  end if;

  -- Freelancer acceptance vs active task path.
  if old.freelancer_id is null then
    if not (old.status = 'Available' and new.freelancer_id = uid and new.status = 'In Progress') then
      raise exception 'GigPay: a freelancer can only accept an available task for themselves' using errcode = '42501';
    end if;
    if new.github_pr_url is distinct from old.github_pr_url
       or new.doc_url is distinct from old.doc_url
       or new.loom_url is distinct from old.loom_url
       or new.submission_notes is distinct from old.submission_notes
       or new.submitted_at is distinct from old.submitted_at
       or new.proof_attached is distinct from old.proof_attached
       or new.proof_hash is distinct from old.proof_hash then
      raise exception 'GigPay: proof fields cannot be set while accepting a task' using errcode = '42501';
    end if;
  elsif old.freelancer_id <> uid then
    raise exception 'GigPay: this task belongs to another freelancer' using errcode = '42501';
  else
    if new.freelancer_id is distinct from old.freelancer_id then
      raise exception 'GigPay: a freelancer cannot reassign a task' using errcode = '42501';
    end if;

    if not is_v2 then
      -- Strict legacy v1 freelancer rules (unchanged)
      if old.status in ('Confirming', 'Failed', 'Available', 'Disputed')
         or (old.status = 'Under Review' and new.status = 'In Progress')
         or new.status not in ('In Progress', 'Under Review', 'Completed', 'Paid')
         or (new.status in ('Completed', 'Paid') and new.status is distinct from old.status) then
        raise exception 'GigPay: a freelancer cannot set this status' using errcode = '42501';
      end if;

      if new.release_tx_hash is distinct from old.release_tx_hash
         or new.completed_at is distinct from old.completed_at
         or new.dispute_reason is distinct from old.dispute_reason
         or new.disputed_at is distinct from old.disputed_at
         or new.disputed_by is distinct from old.disputed_by
         or new.dispute_resolved_at is distinct from old.dispute_resolved_at then
        raise exception 'GigPay: only the client can release or dispute' using errcode = '42501';
      end if;
    else
      -- Escrow v2 freelancer transitions (submit, review timeout release, raise/resolve own dispute, refund, split)
      if old.status in ('Confirming', 'Failed', 'Available') then
        raise exception 'GigPay: a freelancer cannot modify this status' using errcode = '42501';
      elsif old.status = 'In Progress' then
        if new.status not in ('In Progress', 'Under Review', 'Disputed', 'Settled') then
          raise exception 'GigPay: invalid v2 freelancer transition from In Progress' using errcode = '42501';
        end if;
      elsif old.status = 'Under Review' then
        if new.status not in ('Under Review', 'Completed', 'Disputed', 'Settled') then
          raise exception 'GigPay: invalid v2 freelancer transition from Under Review' using errcode = '42501';
        end if;
        if new.status = 'Completed' and (new.release_tx_hash is null or new.release_tx_hash !~ '^[0-9a-f]{64}$') then
          raise exception 'GigPay: v2 review-timeout release requires confirmed 64-hex tx hash' using errcode = '42501';
        end if;
      elsif old.status = 'Disputed' then
        if new.status in ('In Progress', 'Under Review') then
          if (old.disputed_by is not null or old.disputed_by_wallet is not null)
             and coalesce(old.disputed_by::text, '') <> uid::text
             and (old.freelancer_wallet is null or coalesce(old.disputed_by_wallet, old.disputed_by::text, '') <> old.freelancer_wallet) then
            raise exception 'GigPay: only the party who raised the dispute can resolve it' using errcode = '42501';
          end if;
          if new.dispute_resolved_at is null
             or (old.disputed_at is not null and new.dispute_resolved_at <= old.disputed_at) then
            raise exception 'GigPay: dispute resolution timestamp must follow dispute time' using errcode = '42501';
          end if;
        elsif new.status not in ('Disputed', 'Settled') then
          raise exception 'GigPay: invalid v2 freelancer transition from Disputed' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;

  return new;
end;
$$;
