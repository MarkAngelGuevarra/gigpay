-- Sprint 2 D3 (c) and (d), part 1: what the copy job needs to save a payment's status from the blockchain.
-- Add-only: no existing table rule, trigger or policy changes here. The rule that refuses every other status
-- change is a separate migration, switched on once the app and the job are live.
-- The job itself is supabase/functions/copy-escrow-status. It holds no Stellar key.

-- 0. Supabase no longer gives signed-in users access to tables by default. The live project still has these grants,
-- so this changes nothing there; it keeps a new or test database the same. Row rules still decide who sees what.
grant select, insert, update, delete on public.profiles, public.tasks to authenticated, service_role;

-- 1. The Stellar ledger a row was last copied from. A slower, older read can never replace a newer one.
alter table public.tasks add column if not exists chain_ledger bigint;

-- Only the job sets it. A signed-in user who could write a very high number here would make the job skip the row.
create or replace function public.keep_chain_ledger()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.chain_ledger := case when tg_op = 'UPDATE' then old.chain_ledger end;
  end if;
  return new;
end;
$$;
revoke all on function public.keep_chain_ledger() from public, anon, authenticated;

drop trigger if exists keep_chain_ledger on public.tasks;
create trigger keep_chain_ledger
  before insert or update on public.tasks
  for each row execute function public.keep_chain_ledger();

-- 2. One funding transaction pays for one escrow, so it can belong to one task only.
create unique index if not exists tasks_tx_hash_unique
  on public.tasks (tx_hash)
  where tx_hash ~ '^[0-9a-f]{64}$';

-- 3. The job's last run (one row): stops overlapping runs and shows whether the job is working.
create table if not exists public.chain_copy_runs (
  id smallint primary key default 1 check (id = 1),
  started_at timestamptz,
  finished_at timestamptz,
  ledger bigint,
  checked integer,
  changed integer,
  problems integer,
  last_error text
);
insert into public.chain_copy_runs (id) values (1) on conflict (id) do nothing;
alter table public.chain_copy_runs enable row level security;
revoke all on public.chain_copy_runs from public, anon, authenticated;
grant select, update on public.chain_copy_runs to service_role;

-- True when a new run may start: at most one every p_every_secs, however often the job is called.
create or replace function public.chain_copy_start(p_every_secs integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.chain_copy_runs
     set started_at = now()
   where id = 1
     and (started_at is null or started_at <= now() - make_interval(secs => p_every_secs));
  return found;
end;
$$;

-- 4. Payments that can still change on Stellar, or that ended without their transaction link saved yet.
create or replace function public.chain_copy_queue(p_include_v1 boolean)
returns setof public.tasks
language sql
stable
security definer
set search_path = ''
as $$
  select t.*
    from public.tasks t
   where t.status = 'Confirming'
      or (
        t.contract_id = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB'
        and t.on_chain_task_id is not null
        and (
          t.status in ('Available', 'In Progress', 'Under Review', 'Disputed')
          or (t.status = 'Completed' and t.release_tx_hash is null)
          or (t.status = 'Refunded' and t.refund_tx_hash is null)
          or (t.status = 'Settled' and (
            t.settlement_tx_hash is null
            or t.client_payout_stroops is distinct from 0
            or t.freelancer_payout_stroops is distinct from 0
          ))
        )
      )
      or (
        p_include_v1
        and coalesce(t.contract_id, 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3')
          = 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3'
        and t.on_chain_task_id is not null
        and t.status in ('Available', 'In Progress', 'Under Review', 'Disputed')
      )
   order by t.created_at desc
   limit 600;
$$;

-- 5. Saves one payment's copy. p_fields holds only the columns that differ from the contract.
create or replace function public.apply_chain_copy(p_task_id uuid, p_ledger bigint, p_fields jsonb)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'status', 'on_chain_task_id', 'explorer_url',
    'accept_deadline', 'delivery_deadline', 'review_window_secs', 'review_deadline',
    'proof_hash', 'proof_attached', 'submitted_at',
    'disputed_at', 'disputed_by', 'disputed_by_wallet', 'dispute_reason_hash', 'dispute_reason', 'dispute_resolved_at',
    'release_tx_hash', 'refund_tx_hash', 'settlement_tx_hash', 'completed_at',
    'client_payout_stroops', 'freelancer_payout_stroops'
  ];
  fields jsonb := p_fields;
  field text;
  saved public.tasks;
begin
  for field in select jsonb_object_keys(fields) loop
    if field <> all (allowed) then
      raise exception 'GigPay: the blockchain copy cannot set %', field using errcode = '42501';
    end if;
  end loop;

  select * into saved from public.tasks where id = p_task_id for update;
  if not found then
    return null;
  end if;

  -- An older read of Stellar finished late: what is saved is already newer.
  if saved.chain_ledger is not null and (p_ledger is null or p_ledger < saved.chain_ledger) then
    return saved;
  end if;

  if fields ->> 'status' = 'Failed' then
    if saved.status <> 'Confirming' or saved.on_chain_task_id is not null then
      return saved; -- linked to an escrow while this answer was on its way
    end if;
  elsif p_ledger is null then
    raise exception 'GigPay: a copy must say which Stellar ledger it was read at' using errcode = '42501';
  end if;

  if fields ? 'on_chain_task_id' and saved.on_chain_task_id is not null
     and saved.on_chain_task_id is distinct from (fields ->> 'on_chain_task_id')::bigint then
    raise exception 'GigPay: a payment cannot be moved to another escrow' using errcode = '42501';
  end if;

  -- The job may clear a reason it read a moment ago. Text saved since then stays when it matches Stellar's fingerprint.
  if fields ? 'dispute_reason' and saved.dispute_reason is not null
     and encode(sha256(convert_to(btrim(saved.dispute_reason), 'UTF8')), 'hex')
       = coalesce(fields ->> 'dispute_reason_hash', saved.dispute_reason_hash) then
    fields := fields - 'dispute_reason';
  end if;

  saved := jsonb_populate_record(saved, fields);

  update public.tasks t
     set status = saved.status,
         on_chain_task_id = saved.on_chain_task_id,
         explorer_url = saved.explorer_url,
         accept_deadline = saved.accept_deadline,
         delivery_deadline = saved.delivery_deadline,
         review_window_secs = saved.review_window_secs,
         review_deadline = saved.review_deadline,
         proof_hash = saved.proof_hash,
         proof_attached = saved.proof_attached,
         submitted_at = saved.submitted_at,
         disputed_at = saved.disputed_at,
         disputed_by = saved.disputed_by,
         disputed_by_wallet = saved.disputed_by_wallet,
         dispute_reason_hash = saved.dispute_reason_hash,
         dispute_reason = saved.dispute_reason,
         dispute_resolved_at = saved.dispute_resolved_at,
         release_tx_hash = saved.release_tx_hash,
         refund_tx_hash = saved.refund_tx_hash,
         settlement_tx_hash = saved.settlement_tx_hash,
         completed_at = saved.completed_at,
         client_payout_stroops = saved.client_payout_stroops,
         freelancer_payout_stroops = saved.freelancer_payout_stroops,
         chain_ledger = coalesce(p_ledger, t.chain_ledger)
   where t.id = p_task_id
  returning t.* into saved;
  return saved;
end;
$$;

-- 6. Which account signed each accept_task, saved before that transaction is sent. The job checks the freelancer wallet's
-- signature first (registerAccept in handler.js). A transaction belongs to the first account that registered it.
create table if not exists public.accept_registrations (
  task_id uuid not null references public.tasks(id) on delete cascade,
  tx_hash text not null unique check (tx_hash ~ '^[0-9a-f]{64}$'),
  freelancer_id uuid not null references public.profiles(id) on delete cascade,
  registered_at timestamptz not null default now(),
  primary key (task_id, tx_hash)
);
alter table public.accept_registrations enable row level security;
revoke all on public.accept_registrations from public, anon, authenticated, service_role;
grant select on public.accept_registrations to service_role;

-- True when this account may accept this payment and the transaction is now registered to it: a freelancer account,
-- never the client's own.
create or replace function public.register_accept(p_task_id uuid, p_tx_hash text, p_freelancer_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.accept_registrations (task_id, tx_hash, freelancer_id)
  select t.id, p_tx_hash, p.id
    from public.tasks t
    join public.profiles p on p.id = p_freelancer_id and p.role = 'freelancer'
   where t.id = p_task_id
     and t.contract_id = 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB'
     and t.on_chain_task_id is not null
     and t.client_id is distinct from p.id
  on conflict do nothing;

  return exists (
    select 1 from public.accept_registrations a
     where a.tx_hash = p_tx_hash and a.task_id = p_task_id and a.freelancer_id = p_freelancer_id
  );
end;
$$;

-- The only way the job attaches a freelancer's account: from the registration of the accept_task that Stellar confirmed.
-- It must have been registered before that ledger closed (Stellar counts whole seconds), so nobody can claim an accept
-- they first saw on the network.
create or replace function public.link_accepted_freelancer(p_task_id uuid, p_tx_hash text, p_closed_at timestamptz)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.tasks;
begin
  update public.tasks t
     set freelancer_id = a.freelancer_id
    from public.accept_registrations a
   where t.id = p_task_id
     and a.task_id = t.id
     and a.tx_hash = p_tx_hash
     and date_trunc('second', a.registered_at) <= p_closed_at
  returning t.* into saved;
  return saved;
end;
$$;

-- Only the job's server role can call these. Signed-in users and visitors can't.
revoke all on function public.chain_copy_start(integer) from public, anon, authenticated;
revoke all on function public.chain_copy_queue(boolean) from public, anon, authenticated;
revoke all on function public.apply_chain_copy(uuid, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.register_accept(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.link_accepted_freelancer(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.chain_copy_start(integer) to service_role;
grant execute on function public.chain_copy_queue(boolean) to service_role;
grant execute on function public.apply_chain_copy(uuid, bigint, jsonb) to service_role;
grant execute on function public.register_accept(uuid, text, uuid) to service_role;
grant execute on function public.link_accepted_freelancer(uuid, text, timestamptz) to service_role;
