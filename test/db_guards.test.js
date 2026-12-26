/**
 * Automated PostgreSQL / RLS / trigger guard verification against local Supabase.
 * Runs all assertions inside BEGIN ... ROLLBACK so the database is never left dirty.
 *
 * Requires running `supabase_db_gigpay` container (or psql via DATABASE_URL).
 * Command: node test/db_guards.test.js
 */
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const CONTAINER_NAME = process.env.GIGPAY_DB_CONTAINER || 'supabase_db_gigpay';
const ALLOW_NO_DB = process.env.GIGPAY_ALLOW_NO_DB === '1';

function checkDbAvailable() {
  if (process.env.DATABASE_URL) return { mode: 'psql', target: process.env.DATABASE_URL };
  try {
    const running = execFileSync(
      'docker',
      ['inspect', '-f', '{{.State.Running}}', CONTAINER_NAME],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
    if (running === 'true') return { mode: 'docker', target: CONTAINER_NAME };
  } catch {
    // Container unavailable
  }
  return null;
}

function runPsql(connection, sql) {
  const args = connection.mode === 'docker'
    ? ['exec', '-i', connection.target, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']
    : [connection.target, '-v', 'ON_ERROR_STOP=1'];
  const cmd = connection.mode === 'docker' ? 'docker' : 'psql';
  return execFileSync(cmd, args, { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

const GUARD_SQL = `
BEGIN;

-- Seed 3 test users (Client 1, Freelancer 1, Freelancer 2) inside the rolled-back tx
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-4000-a000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dbguard-c1@example.local', 'x', now(), '{"provider":"email","providers":["email"]}', '{"role":"client","display_name":"Client One"}', now(), now()),
  ('00000000-0000-4000-a000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dbguard-f1@example.local', 'x', now(), '{"provider":"email","providers":["email"]}', '{"role":"freelancer","display_name":"Freelancer One"}', now(), now()),
  ('00000000-0000-4000-a000-000000000003', '00000000-0000-0000-0000-000000000003', 'authenticated', 'authenticated', 'dbguard-f2@example.local', 'x', now(), '{"provider":"email","providers":["email"]}', '{"role":"freelancer","display_name":"Freelancer Two"}', now(), now());

DO $$
DECLARE
  c1 CONSTANT uuid := '00000000-0000-4000-a000-000000000001';
  f1 CONSTANT uuid := '00000000-0000-4000-a000-000000000002';
  f2 CONSTANT uuid := '00000000-0000-4000-a000-000000000003';
  w_client CONSTANT text := 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  w_free   CONSTANT text := 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  t_id uuid;
  t_null_client uuid;
  t_v2 uuid;
  t_v2_cancel uuid;
  v2_contract CONSTANT text := 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
  w_arb    CONSTANT text := 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  row_cnt int;
  cur_status text;
  blocked boolean;
BEGIN
  -- 0. Anonymous role cannot insert tasks or read private pool table
  SET LOCAL ROLE anon;
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id) VALUES ('Anon Task', 5, 'Available', c1);
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Anonymous role inserted into tasks'; END IF;

  SET LOCAL ROLE authenticated;

  -- 1. Profile guards: cannot set is_kyc_verified or mutate role after registration
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
  blocked := false;
  BEGIN
    UPDATE public.profiles SET is_kyc_verified = true WHERE id = f1;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Profile guard failed: user updated is_kyc_verified'; END IF;

  blocked := false;
  BEGIN
    UPDATE public.profiles SET role = 'client' WHERE id = f1;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Profile guard failed: user flipped role after registration'; END IF;

  -- 2. The practice wallet funding pool is gone: no table and no function that returns a server key
  IF to_regclass('public.practice_wallet_fundings') IS NOT NULL THEN RAISE EXCEPTION 'Funding pool table still exists'; END IF;
  IF to_regprocedure('public.gigpay_testnet_pool_secret()') IS NOT NULL THEN RAISE EXCEPTION 'Funding pool key function still exists'; END IF;

  -- 3. Task INSERT guards: freelancer cannot insert task
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id) VALUES ('Bad Freelancer Task', 5, 'Available', f1);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Freelancer insert should be blocked'; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);

  -- Check constraints on amount, status, explorer_url, and insert trigger guards
  FOR cur_status IN SELECT unnest(ARRAY['-5', 'NaN', '0']) LOOP
    blocked := false;
    BEGIN
      INSERT INTO public.tasks (title, amount, status, client_id)
      VALUES ('Bad Amount', cur_status::numeric, 'Available', c1);
    EXCEPTION WHEN check_violation THEN
      blocked := true;
    END;
    IF NOT blocked THEN RAISE EXCEPTION 'Bad amount % insert should fail check constraint', cur_status; END IF;
  END LOOP;

  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id, explorer_url)
    VALUES ('Bad Explorer', 5, 'Available', c1, 'http://evil.example/tx/1');
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Non-HTTPS external explorer_url should fail check constraint'; END IF;

  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id) VALUES ('Bad Status', 5, 'HackedStatus', c1);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Invalid initial status should be blocked by insert guard'; END IF;

  -- Verify underlying tasks_status_valid CHECK constraint directly (when auth.uid() is NULL / service role)
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status) VALUES ('Bad Status Constraint', 5, 'HackedStatus');
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Invalid status insert should fail tasks_status_valid check constraint'; END IF;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);

  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id, client_wallet, freelancer_wallet)
    VALUES ('Self Dealing', 5, 'Available', c1, w_client, w_client);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Self-dealing wallet insert should fail'; END IF;

  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id) VALUES ('Precompleted', 5, 'Completed', c1);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Pre-completed insert should fail'; END IF;

  -- Valid client insert as Confirming -> promote to Available
  INSERT INTO public.tasks (title, amount, status, client_id, client_wallet, freelancer_wallet, tx_hash, on_chain_task_id)
  VALUES ('Verified Task', 5, 'Confirming', c1, w_client, w_free, repeat('a', 64), 8888)
  RETURNING id INTO t_id;

  UPDATE public.tasks SET status = 'Available' WHERE id = t_id;

  -- Client cannot assign freelancer_id on an Available task (would wedge escrow)
  blocked := false;
  BEGIN
    UPDATE public.tasks SET freelancer_id = f1 WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Client must not pre-assign freelancer_id on Available task'; END IF;

  -- Client cannot skip freelancer acceptance (Available -> Completed)
  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Completed' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Client must not bypass freelancer acceptance'; END IF;

  -- Client cannot mutate immutable escrow fields (amount / client_wallet / tx_hash)
  blocked := false;
  BEGIN
    UPDATE public.tasks SET amount = 999 WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Client must not alter amount'; END IF;

  -- 4. Freelancer 1 accepts Available -> In Progress
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);

  blocked := false;
  BEGIN
    UPDATE public.tasks SET freelancer_id = f1, status = 'In Progress', title = 'Hijacked' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Freelancer must not alter title during accept'; END IF;

  UPDATE public.tasks SET freelancer_id = f1, status = 'In Progress' WHERE id = t_id;

  -- Freelancer cannot directly mark In Progress task Completed or set release/dispute fields
  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Completed' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Freelancer must not set status to Completed'; END IF;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET disputed_at = now() WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Freelancer must not set dispute timestamps'; END IF;

  -- Freelancer 2 cannot hijack or modify Freelancer 1's active task
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f2::text, 'role', 'authenticated')::text, true);
  UPDATE public.tasks SET submission_notes = 'hijack' WHERE id = t_id;
  GET DIAGNOSTICS row_cnt = ROW_COUNT;
  IF row_cnt <> 0 THEN RAISE EXCEPTION 'Other freelancer modified task (row_cnt=%)', row_cnt; END IF;

  -- Freelancer 1 submits proof with non-https URL -> rejected by CHECK constraint
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
  blocked := false;
  BEGIN
    UPDATE public.tasks
    SET status = 'Under Review', proof_attached = true, github_pr_url = 'http://insecure.local/pr/1'
    WHERE id = t_id;
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Non-HTTPS proof URL should fail check constraint'; END IF;

  -- Valid https proof moves to Under Review
  UPDATE public.tasks
  SET status = 'Under Review', proof_attached = true, github_pr_url = 'https://github.com/gigpay/demo/pull/1', submitted_at = now()
  WHERE id = t_id;

  -- Freelancer cannot downgrade Under Review back to In Progress
  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'In Progress' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Freelancer must not downgrade Under Review to In Progress'; END IF;

  -- Client cannot alter freelancer deliverables/proof
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);
  blocked := false;
  BEGIN
    UPDATE public.tasks SET github_pr_url = 'https://github.com/attacker/fake/pull/9' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Client must not alter freelancer proof URL'; END IF;

  -- 5. Dispute & Resolution guards (Client 1)
  UPDATE public.tasks
  SET status = 'Disputed', dispute_reason = 'Needs fix', disputed_at = now() - interval '10 minutes', disputed_by = c1::text
  WHERE id = t_id;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Completed' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Cannot release while Disputed'; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Under Review', submission_notes = 'bypass' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Freelancer cannot submit proof while Disputed'; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);
  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Under Review', dispute_resolved_at = now() - interval '20 minutes' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Resolution before disputed_at must fail'; END IF;

  UPDATE public.tasks SET status = 'Under Review', dispute_resolved_at = now() WHERE id = t_id;
  UPDATE public.tasks SET status = 'Completed', release_tx_hash = repeat('b', 64), completed_at = now() WHERE id = t_id;

  -- Completed task cannot be downgraded or have metadata mutated
  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Available' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Completed task downgrade must fail'; END IF;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET title = 'Renamed After Release', dispute_reason = 'Retroactive dispute' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Completed task title/dispute metadata mutation must fail'; END IF;

  -- Assigned freelancer late Under Review status ping stays Completed, but proof overwrite is blocked when proof_attached is true
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
  UPDATE public.tasks SET status = 'Under Review' WHERE id = t_id;
  SELECT status INTO cur_status FROM public.tasks WHERE id = t_id;
  IF cur_status <> 'Completed' THEN RAISE EXCEPTION 'Expected Completed to stay Completed, got %', cur_status; END IF;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET github_pr_url = 'https://github.com/gigpay/demo/pull/999' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Completed task proof_attached overwrite must fail'; END IF;

  -- Nullable client_id legacy row: freelancer cannot overwrite completed proof when client_id is NULL
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.tasks (title, amount, status, client_id, freelancer_id, proof_attached, github_pr_url)
  VALUES ('Legacy Null Client', 3, 'Completed', NULL, f1, true, 'https://github.com/gigpay/demo/pull/2')
  RETURNING id INTO t_null_client;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
  blocked := false;
  BEGIN
    UPDATE public.tasks SET submission_notes = 'overwrite null client' WHERE id = t_null_client;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Completed proof overwrite on client_id IS NULL row must fail'; END IF;

  -- 6. Sprint 2 D3.3 Escrow v2 security hardening (20261222000000_escrow_v2_security_hardening.sql)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);

  -- Unsupported contract_id is rejected by tasks_contract_id_supported
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id, contract_id)
    VALUES ('Fake Contract', 5, 'Available', c1, 'CA3KPJIZIW5NOU52NX46WBG4EXGKISB3U4YXQSV37M65HZAY27U35DDM');
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Unsupported contract_id insert should fail check constraint'; END IF;

  -- No arbitrator on new tasks during the Testnet pilot
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id, contract_id, client_wallet, freelancer_wallet, arbitrator_wallet)
    VALUES ('Arbitrated', 5, 'Confirming', c1, v2_contract, w_client, w_free, w_arb);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'arbitrator_wallet insert should be blocked during the pilot'; END IF;

  -- v2 cancel: Available -> Refunded needs a 64-hex refund_tx_hash
  INSERT INTO public.tasks (title, amount, status, client_id, contract_id, client_wallet, freelancer_wallet, tx_hash, on_chain_task_id)
  VALUES ('V2 Cancel', 5, 'Confirming', c1, v2_contract, w_client, w_free, repeat('c', 64), 990001)
  RETURNING id INTO t_v2_cancel;
  UPDATE public.tasks SET status = 'Available' WHERE id = t_v2_cancel;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Refunded' WHERE id = t_v2_cancel;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'v2 Refunded without refund_tx_hash should be blocked'; END IF;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Refunded', refund_tx_hash = 'not-a-hash' WHERE id = t_v2_cancel;
  EXCEPTION WHEN SQLSTATE '42501' OR check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'v2 Refunded with malformed refund_tx_hash should be blocked'; END IF;

  UPDATE public.tasks SET status = 'Refunded', refund_tx_hash = repeat('d', 64) WHERE id = t_v2_cancel;

  -- v2 settlement: Settled needs settlement_tx_hash and an exact, non-negative split (5 XLM = 50000000 stroops)
  INSERT INTO public.tasks (title, amount, status, client_id, contract_id, client_wallet, freelancer_wallet, tx_hash, on_chain_task_id)
  VALUES ('V2 Settle', 5, 'Confirming', c1, v2_contract, w_client, w_free, repeat('e', 64), 990002)
  RETURNING id INTO t_v2;
  UPDATE public.tasks SET status = 'Available' WHERE id = t_v2;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
  UPDATE public.tasks SET freelancer_id = f1, status = 'In Progress' WHERE id = t_v2;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Settled', client_payout_stroops = 50000000, freelancer_payout_stroops = 0 WHERE id = t_v2;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'v2 Settled without settlement_tx_hash should be blocked'; END IF;

  blocked := false;
  BEGIN
    UPDATE public.tasks
    SET status = 'Settled', settlement_tx_hash = repeat('f', 64), client_payout_stroops = 0, freelancer_payout_stroops = 500000000
    WHERE id = t_v2;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'v2 Settled with inflated payout split should be blocked'; END IF;

  blocked := false;
  BEGIN
    UPDATE public.tasks
    SET status = 'Settled', settlement_tx_hash = repeat('f', 64), client_payout_stroops = 50000000, freelancer_payout_stroops = NULL
    WHERE id = t_v2;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'v2 Settled with a missing payout side should be blocked'; END IF;

  blocked := false;
  BEGIN
    UPDATE public.tasks
    SET status = 'Settled', settlement_tx_hash = repeat('f', 64), client_payout_stroops = -1, freelancer_payout_stroops = 50000001
    WHERE id = t_v2;
  EXCEPTION WHEN SQLSTATE '42501' OR check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'v2 Settled with a negative payout should be blocked'; END IF;

  -- Valid freelancer refund settlement (client gets everything)
  UPDATE public.tasks
  SET status = 'Settled', settlement_tx_hash = repeat('f', 64), client_payout_stroops = 50000000, freelancer_payout_stroops = 0
  WHERE id = t_v2;
  SELECT status INTO cur_status FROM public.tasks WHERE id = t_v2;
  IF cur_status <> 'Settled' THEN RAISE EXCEPTION 'Expected valid v2 settlement to be Settled, got %', cur_status; END IF;

  -- After settlement the claimed side may be zeroed, never made negative
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);
  UPDATE public.tasks SET client_payout_stroops = 0 WHERE id = t_v2;
  blocked := false;
  BEGIN
    UPDATE public.tasks SET client_payout_stroops = -5 WHERE id = t_v2;
  EXCEPTION WHEN SQLSTATE '42501' OR check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Settled payout must never go negative'; END IF;
END $$;

-- 7. Sprint 2 D3 (c), part 1: the copy job's database functions (20261226010000_copy_status_from_chain.sql)
DO $$
DECLARE
  c1 CONSTANT uuid := '00000000-0000-4000-a000-000000000001';
  f1 CONSTANT uuid := '00000000-0000-4000-a000-000000000002';
  f2 CONSTANT uuid := '00000000-0000-4000-a000-000000000003';
  w_client CONSTANT text := 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  w_free   CONSTANT text := 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  v2_contract CONSTANT text := 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
  t_id uuid;
  other_id uuid;
  saved public.tasks;
  blocked boolean;
  call text;
  bad_fields jsonb;
  who text;
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);
  INSERT INTO public.tasks (title, amount, status, client_id, contract_id, client_wallet, freelancer_wallet, tx_hash, chain_ledger)
  VALUES ('Copied', 5, 'Confirming', c1, v2_contract, w_client, w_free, repeat('1', 64), 999999999)
  RETURNING id INTO t_id;

  -- A signed-in user can't mark a payment as already copied, which would make the job skip it
  UPDATE public.tasks SET chain_ledger = 999999999 WHERE id = t_id;
  SELECT * INTO saved FROM public.tasks WHERE id = t_id;
  IF saved.chain_ledger IS NOT NULL THEN RAISE EXCEPTION 'A user could set chain_ledger to %', saved.chain_ledger; END IF;

  -- One funding transaction belongs to one task only
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id, contract_id, client_wallet, freelancer_wallet, tx_hash)
    VALUES ('Same funding twice', 5, 'Confirming', c1, v2_contract, w_client, w_free, repeat('1', 64));
  EXCEPTION WHEN unique_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'A funding transaction was used for two tasks'; END IF;

  -- Signed-in users and visitors can't call the job's functions or read its run table
  FOREACH who IN ARRAY ARRAY['authenticated', 'anon'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', who);
    FOREACH call IN ARRAY ARRAY[
      format('SELECT public.apply_chain_copy(%L, 1, ''{"status":"Completed"}'')', t_id),
      'SELECT public.chain_copy_start(0)',
      'SELECT * FROM public.chain_copy_queue(true)',
      'SELECT * FROM public.chain_copy_runs',
      format('SELECT public.register_accept(%L, repeat(''4'', 64), %L)', t_id, f1),
      format('SELECT public.link_accepted_freelancer(%L, repeat(''4'', 64), now())', t_id),
      'SELECT * FROM public.accept_registrations',
      format('INSERT INTO public.accept_registrations (task_id, tx_hash, freelancer_id) VALUES (%L, repeat(''4'', 64), %L)', t_id, f2),
      'UPDATE public.chain_copy_runs SET started_at = null'
    ] LOOP
      blocked := false;
      BEGIN
        EXECUTE call;
      EXCEPTION WHEN insufficient_privilege THEN
        blocked := true;
      END;
      IF NOT blocked THEN RAISE EXCEPTION '% could run: %', who, call; END IF;
    END LOOP;
  END LOOP;

  SET LOCAL ROLE service_role;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  IF NOT EXISTS (SELECT 1 FROM public.chain_copy_queue(false) q WHERE q.id = t_id) THEN
    RAISE EXCEPTION 'A confirming payment is missing from the queue';
  END IF;

  -- The confirmed funding links the escrow and opens the payment
  saved := public.apply_chain_copy(t_id, 100, '{"status":"Available","on_chain_task_id":880001,"accept_deadline":"2026-12-30T00:00:00.000Z","review_window_secs":259200}');
  IF saved.status <> 'Available' OR saved.on_chain_task_id <> 880001 OR saved.chain_ledger <> 100 OR saved.title <> 'Copied' THEN
    RAISE EXCEPTION 'The copy did not open the payment: %', to_jsonb(saved);
  END IF;

  -- Only columns copied from Stellar can be set, and never another escrow's number
  FOREACH bad_fields IN ARRAY ARRAY[
    '{"amount":500}', '{"client_id":null}', '{"client_wallet":"x"}', '{"title":"x"}', '{"tx_hash":"x"}',
    '{"chain_ledger":1}', '{"on_chain_task_id":880002}', jsonb_build_object('freelancer_id', f1)::text
  ]::jsonb[] LOOP
    blocked := false;
    BEGIN
      PERFORM public.apply_chain_copy(t_id, 101, bad_fields);
    EXCEPTION WHEN insufficient_privilege THEN
      blocked := true;
    END;
    IF NOT blocked THEN RAISE EXCEPTION 'The copy could set %', bad_fields; END IF;
  END LOOP;

  -- A status needs the ledger it was read at; "Failed" never undoes a linked payment
  saved := public.apply_chain_copy(t_id, NULL, '{"status":"Completed"}');
  IF saved.status <> 'Available' THEN RAISE EXCEPTION 'A status was saved without its ledger'; END IF;
  saved := public.apply_chain_copy(t_id, NULL, '{"status":"Failed"}');
  IF saved.status <> 'Available' THEN RAISE EXCEPTION 'A linked payment became %', saved.status; END IF;

  -- An accept is registered to one freelancer account before it is sent: never the client's, and never taken over
  IF public.register_accept(t_id, repeat('4', 64), c1) THEN RAISE EXCEPTION 'A client account registered an accept'; END IF;
  UPDATE public.tasks SET client_id = f2 WHERE id = t_id;
  IF public.register_accept(t_id, repeat('4', 64), f2) THEN RAISE EXCEPTION 'The payment''s own client registered its accept'; END IF;
  UPDATE public.tasks SET client_id = c1 WHERE id = t_id;
  IF NOT public.register_accept(t_id, repeat('4', 64), f1) THEN RAISE EXCEPTION 'The freelancer could not register'; END IF;
  IF NOT public.register_accept(t_id, repeat('4', 64), f1) THEN RAISE EXCEPTION 'Asking twice was refused'; END IF;
  IF public.register_accept(t_id, repeat('4', 64), f2) THEN RAISE EXCEPTION 'A second account took over a registered accept'; END IF;
  IF public.register_accept('00000000-0000-4000-a000-00000000ffff', repeat('5', 64), f1) THEN RAISE EXCEPTION 'An unknown payment was registered'; END IF;
  blocked := false;
  BEGIN
    PERFORM public.register_accept(t_id, 'not-a-hash', f1);
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Something that is not a transaction hash was registered'; END IF;
  blocked := false;
  BEGIN
    INSERT INTO public.accept_registrations (task_id, tx_hash, freelancer_id) VALUES (t_id, repeat('6', 64), f2);
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'The job wrote a registration without its function'; END IF;

  -- Registering attaches nobody. Only that transaction, confirmed after it was registered, does.
  saved := public.apply_chain_copy(t_id, 110, '{"status":"In Progress"}');
  IF saved.freelancer_id IS NOT NULL THEN RAISE EXCEPTION 'An account was attached before Stellar confirmed its accept'; END IF;
  saved := public.link_accepted_freelancer(t_id, repeat('5', 64), now());
  IF saved.id IS NOT NULL THEN RAISE EXCEPTION 'An unregistered accept attached an account'; END IF;
  saved := public.link_accepted_freelancer(t_id, repeat('4', 64), now() - interval '2 seconds');
  IF saved.id IS NOT NULL THEN RAISE EXCEPTION 'An accept registered after Stellar confirmed it attached an account'; END IF;
  SELECT * INTO saved FROM public.tasks WHERE id = t_id;
  IF saved.freelancer_id IS NOT NULL THEN RAISE EXCEPTION 'A refused accept still attached an account'; END IF;
  saved := public.link_accepted_freelancer(t_id, repeat('4', 64), date_trunc('second', now()));
  IF saved.freelancer_id IS DISTINCT FROM f1 OR saved.status <> 'In Progress' THEN RAISE EXCEPTION 'The freelancer was not attached'; END IF;

  -- A dispute raised outside the app, its end, and a slow old read arriving late
  saved := public.apply_chain_copy(t_id, 120, jsonb_build_object('status', 'Disputed', 'disputed_at', '2026-12-26T01:00:00.000Z', 'disputed_by_wallet', w_free, 'dispute_reason_hash', repeat('9', 64)));
  IF saved.status <> 'Disputed' OR saved.disputed_by_wallet <> w_free THEN RAISE EXCEPTION 'The outside dispute was not saved'; END IF;

  -- A run that read the row before the reason was saved can't erase it; a text that isn't the one on Stellar is cleared
  UPDATE public.tasks SET dispute_reason = 'Wrong file' WHERE id = t_id;
  saved := public.apply_chain_copy(t_id, 121, jsonb_build_object('dispute_reason', null, 'dispute_reason_hash', encode(sha256('Wrong file'), 'hex')));
  IF saved.dispute_reason IS DISTINCT FROM 'Wrong file' THEN RAISE EXCEPTION 'A late run erased the dispute reason'; END IF;
  saved := public.apply_chain_copy(t_id, 122, jsonb_build_object('dispute_reason', null, 'dispute_reason_hash', repeat('8', 64)));
  IF saved.dispute_reason IS NOT NULL THEN RAISE EXCEPTION 'A reason from another pause was kept'; END IF;

  saved := public.apply_chain_copy(t_id, 130, '{"status":"In Progress","dispute_resolved_at":"2026-12-26T02:00:00.000Z"}');
  saved := public.apply_chain_copy(t_id, 125, '{"status":"Disputed"}');
  IF saved.status <> 'In Progress' OR saved.chain_ledger <> 130 THEN RAISE EXCEPTION 'An old read replaced a newer one: %', saved.status; END IF;

  -- The end of a payment leaves the queue only once its transaction link is saved
  saved := public.apply_chain_copy(t_id, 140, '{"status":"Completed","completed_at":"2026-12-26T03:00:00.000Z"}');
  IF NOT EXISTS (SELECT 1 FROM public.chain_copy_queue(false) q WHERE q.id = t_id) THEN RAISE EXCEPTION 'The missing release link was given up'; END IF;
  saved := public.apply_chain_copy(t_id, 141, jsonb_build_object('release_tx_hash', repeat('2', 64)));
  IF EXISTS (SELECT 1 FROM public.chain_copy_queue(true) q WHERE q.id = t_id) THEN RAISE EXCEPTION 'A finished payment is still in the queue'; END IF;

  -- A funding that never arrived
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.tasks (title, amount, status, client_id, contract_id, tx_hash)
  VALUES ('Never sent', 5, 'Confirming', c1, v2_contract, repeat('3', 64)) RETURNING id INTO other_id;
  SET LOCAL ROLE service_role;
  blocked := false;
  BEGIN
    PERFORM public.apply_chain_copy(other_id, NULL, '{"status":"Available"}');
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'A first copy was saved without its ledger'; END IF;
  saved := public.apply_chain_copy(other_id, NULL, '{"status":"Failed"}');
  IF saved.status <> 'Failed' THEN RAISE EXCEPTION 'The unsent funding is still %', saved.status; END IF;
  saved := public.apply_chain_copy('00000000-0000-4000-a000-00000000ffff', 1, '{"status":"Available"}');
  IF saved.id IS NOT NULL THEN RAISE EXCEPTION 'An unknown payment returned a row'; END IF;

  -- Runs can't overlap
  UPDATE public.chain_copy_runs SET started_at = now() - interval '46 seconds';
  IF NOT public.chain_copy_start(45) THEN RAISE EXCEPTION 'A due run was refused'; END IF;
  IF public.chain_copy_start(45) THEN RAISE EXCEPTION 'Two runs started at once'; END IF;
END $$;

ROLLBACK;
`;

console.log('\n=== PostgreSQL RLS & Trigger Guards ===\n');
const conn = checkDbAvailable();
if (!conn) {
  if (ALLOW_NO_DB) {
    console.log('  SKIPPED: Local Supabase DB not running and GIGPAY_ALLOW_NO_DB=1.');
    process.exit(0);
  }
  console.error(`  FAIL: Could not reach running Postgres (${CONTAINER_NAME}). Start local Supabase or set DATABASE_URL.`);
  process.exit(1);
}

const out = runPsql(conn, GUARD_SQL);
assert.ok(out.includes('ROLLBACK'), 'Transaction must cleanly roll back all temporary guard fixtures');
console.log('  ✅ All profile, pool/anon RLS, check constraints, escrow insert/update, dispute, Completed-immutability, Escrow v2 hardening, and blockchain copy DB guards passed (rolled back cleanly).\n');
