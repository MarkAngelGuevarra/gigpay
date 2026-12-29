-- Sprint 2 D3 (c), part 2: only the copy of the blockchain can change a payment's status.
-- The two functions that save the copy (20261226010000_copy_status_from_chain.sql) now run as their own database role.
-- The task rules let only that role change what comes from Stellar. Signed-in users, the server key and our own
-- dashboard login are refused, so there is no manual "unpause".
-- Also: people who aren't signed in can't read tasks or profiles, as PRIVACY.md says.

-- 1. The role of the copy. Nobody can log in as it, and the server key can't switch to it.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'gigpay_chain_copy') then
    create role gigpay_chain_copy nologin;
  end if;
end;
$$;

grant usage on schema public to gigpay_chain_copy;
grant select on public.tasks, public.accept_registrations to gigpay_chain_copy;
grant update (
  status, on_chain_task_id, explorer_url, accept_deadline, delivery_deadline, review_window_secs, review_deadline,
  proof_hash, proof_attached, submitted_at,
  disputed_at, disputed_by, disputed_by_wallet, dispute_reason_hash, dispute_reason, dispute_resolved_at,
  release_tx_hash, refund_tx_hash, settlement_tx_hash, completed_at,
  client_payout_stroops, freelancer_payout_stroops, chain_ledger, freelancer_id
) on public.tasks to gigpay_chain_copy;

drop policy if exists "The blockchain copy can read tasks" on public.tasks;
create policy "The blockchain copy can read tasks"
  on public.tasks for select to gigpay_chain_copy using (true);
drop policy if exists "The blockchain copy can update tasks" on public.tasks;
create policy "The blockchain copy can update tasks"
  on public.tasks for update to gigpay_chain_copy using (true) with check (true);
drop policy if exists "The blockchain copy can read accepts" on public.accept_registrations;
create policy "The blockchain copy can read accepts"
  on public.accept_registrations for select to gigpay_chain_copy using (true);

-- Handing over a function needs these two rights for a moment. Who may call the functions stays the same.
-- Keep the name "postgres" here: "grant ... to current_user" crashes the Supabase Postgres 17.6.1.141 server.
grant gigpay_chain_copy to postgres with inherit false, set true;
grant create on schema public to gigpay_chain_copy;
alter function public.apply_chain_copy(uuid, bigint, jsonb) owner to gigpay_chain_copy;
alter function public.link_accepted_freelancer(uuid, text, timestamptz) owner to gigpay_chain_copy;
revoke create on schema public from gigpay_chain_copy;
revoke gigpay_chain_copy from postgres;

-- 2. New payments start as "Confirming", whoever adds them. Every column not named here must be empty.
create or replace function public.enforce_task_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is not null and not exists (
    select 1 from public.profiles p
    where p.id = uid and p.role = 'client'
  ) then
    raise exception 'GigPay: only client accounts can create tasks' using errcode = '42501';
  end if;

  if (uid is not null and new.client_id is distinct from uid)
     or new.status is distinct from 'Confirming'
     or new.client_wallet = new.freelancer_wallet
     or exists (
       select 1
         from jsonb_each(to_jsonb(new)) f
        where f.value not in ('null', 'false')
          and f.key not in (
            'id', 'created_at', 'title', 'amount', 'status', 'client_id', 'client_wallet', 'freelancer_wallet',
            'contract_id', 'tx_hash', 'accept_deadline', 'delivery_deadline', 'review_window_secs'
          )
     ) then
    raise exception 'GigPay: invalid initial escrow task fields' using errcode = '42501';
  end if;

  return new;
end;
$$;

-- 3. What each person may change on a payment. Every column not named here is locked, new ones too.
create or replace function public.enforce_task_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid;
  is_v2 boolean := (
    old.contract_id is not null
    and old.contract_id <> 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3'
  );
  is_final boolean := old.status in ('Completed', 'Paid', 'Refunded', 'Settled');
  own_role text;
  allowed text[];
  changed text[];
begin
  -- The copy of the blockchain. Its functions check what they save.
  if current_user = 'gigpay_chain_copy' then
    return new;
  end if;

  uid := auth.uid();

  -- A freelancer who sends v1 work just after the release may still attach it. The payment stays released.
  if uid = old.freelancer_id and old.status in ('Completed', 'Paid') and new.status = 'Under Review' then
    new.status := old.status;
  end if;

  select coalesce(array_agg(f.key), '{}') into changed
    from jsonb_each(to_jsonb(new)) f
   where f.value is distinct from to_jsonb(old) -> f.key;

  -- No signed-in user: our team in the dashboard, or the server key. For a data request they may retitle a payment and
  -- empty its account links and personal text. They can't pause, resume or finish a payment.
  if uid is null then
    allowed := array['title', 'client_id', 'freelancer_id', 'disputed_by', 'github_pr_url', 'doc_url', 'loom_url', 'submission_notes', 'dispute_reason'];
    if not changed <@ allowed
       or jsonb_strip_nulls(to_jsonb(new)) ?| array_remove(changed, 'title') then
      raise exception 'GigPay: only the blockchain copy can change this payment' using errcode = '42501';
    end if;
    return new;
  end if;

  select p.role into own_role from public.profiles p where p.id = uid;

  if uid = old.client_id then
    if own_role is distinct from 'client' then
      raise exception 'GigPay: client role required to manage escrow' using errcode = '42501';
    end if;

    allowed := case
      when is_final then '{}'
      when is_v2 then array['title', 'dispute_reason']
      -- The v1 contract has no pause, so on v1 it is a note that only the client writes.
      else array['title', 'dispute_reason', 'status', 'disputed_at', 'disputed_by', 'dispute_resolved_at']
    end;

    if 'status' = any (changed) and not (
      (old.status in ('In Progress', 'Under Review') and new.status in ('In Progress', 'Under Review', 'Disputed'))
      or (old.status = 'Disputed' and new.status in ('In Progress', 'Under Review'))
    ) then
      raise exception 'GigPay: the client cannot set this status' using errcode = '42501';
    end if;
    if old.status = 'Disputed' and 'status' = any (changed)
       and (new.dispute_resolved_at is null or new.dispute_resolved_at <= old.disputed_at) then
      raise exception 'GigPay: dispute resolution timestamp must follow dispute time' using errcode = '42501';
    end if;

  else
    if own_role is distinct from 'freelancer' then
      raise exception 'GigPay: freelancer role required for task actions' using errcode = '42501';
    end if;

    if old.freelancer_id is null then
      -- v1 has no accept step on Stellar, so accepting is a note. On v2 only a confirmed accept_task attaches an account.
      if is_v2 or old.status <> 'Available' or new.freelancer_id is distinct from uid or new.status <> 'In Progress' then
        raise exception 'GigPay: a freelancer can only accept an available v1 task for themselves' using errcode = '42501';
      end if;
      allowed := array['freelancer_id', 'status'];
    elsif old.freelancer_id <> uid then
      raise exception 'GigPay: this task belongs to another freelancer' using errcode = '42501';
    else
      allowed := case
        when old.status in ('Confirming', 'Failed', 'Available', 'Refunded', 'Settled') then '{}'
        when is_final and coalesce(old.proof_attached, false) then '{}'
        when is_v2 and is_final then array['github_pr_url', 'doc_url', 'loom_url', 'submission_notes']
        when is_v2 then array['github_pr_url', 'doc_url', 'loom_url', 'submission_notes', 'dispute_reason']
        when old.status = 'Disputed' then '{}'
        else array['github_pr_url', 'doc_url', 'loom_url', 'submission_notes', 'submitted_at', 'proof_attached', 'status']
      end;

      if 'status' = any (changed) and not (old.status = 'In Progress' and new.status = 'Under Review') then
        raise exception 'GigPay: a freelancer cannot set this status' using errcode = '42501';
      end if;
    end if;
  end if;

  if not changed <@ allowed then
    raise exception 'GigPay: these payment fields cannot be changed: %', array_to_string(changed, ', ') using errcode = '42501';
  end if;
  return new;
end;
$$;

-- These two rules are part of the ones above now: nobody but the copy can set the ledger number, a refund or a settlement.
drop trigger if exists keep_chain_ledger on public.tasks;
drop function if exists public.keep_chain_ledger();
drop trigger if exists enforce_task_v2_update_hardening on public.tasks;
drop function if exists public.enforce_task_v2_update_hardening();

-- 4. People who aren't signed in can't read tasks or profiles. Signed-in users keep reading the task list
-- ("Authenticated users can view tasks") and can read their own profile.
drop policy if exists "Public can view tasks" on public.tasks;
drop policy if exists "Public profiles are viewable by everyone." on public.profiles;
drop policy if exists "Users can view their own profile." on public.profiles;
create policy "Users can view their own profile."
  on public.profiles for select to authenticated using (auth.uid() = id);
revoke select on public.tasks, public.profiles from anon;
