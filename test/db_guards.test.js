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
  v2_contract CONSTANT text := 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
  w_arb    CONSTANT text := 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  row_cnt int;
  cur_status text;
  blocked boolean;
BEGIN
  -- 0. Anonymous role cannot insert tasks, and cannot read tasks or profiles
  SET LOCAL ROLE anon;
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id) VALUES ('Anon Task', 5, 'Available', c1);
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Anonymous role inserted into tasks'; END IF;

  -- PRIVACY.md: people who aren't signed in can't read tasks or profiles
  FOREACH cur_status IN ARRAY ARRAY['tasks', 'profiles'] LOOP
    blocked := false;
    BEGIN
      EXECUTE format('SELECT id FROM public.%I LIMIT 1', cur_status);
    EXCEPTION WHEN insufficient_privilege THEN
      blocked := true;
    END;
    IF NOT blocked THEN RAISE EXCEPTION 'A visitor could read public.%', cur_status; END IF;
  END LOOP;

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
      VALUES ('Bad Amount', cur_status::numeric, 'Confirming', c1);
    EXCEPTION WHEN check_violation THEN
      blocked := true;
    END;
    IF NOT blocked THEN RAISE EXCEPTION 'Bad amount % insert should fail check constraint', cur_status; END IF;
  END LOOP;

  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id) VALUES ('Bad Status', 5, 'HackedStatus', c1);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Invalid initial status should be blocked by insert guard'; END IF;

  -- The CHECK constraints below the triggers, tested with the triggers off
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  ALTER TABLE public.tasks DISABLE TRIGGER USER;
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status) VALUES ('Bad Status Constraint', 5, 'HackedStatus');
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Invalid status insert should fail tasks_status_valid check constraint'; END IF;
  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, explorer_url) VALUES ('Bad Explorer', 5, 'Available', 'http://evil.example/tx/1');
  EXCEPTION WHEN check_violation THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'Non-HTTPS external explorer_url should fail check constraint'; END IF;
  ALTER TABLE public.tasks ENABLE TRIGGER USER;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);

  blocked := false;
  BEGIN
    INSERT INTO public.tasks (title, amount, status, client_id, client_wallet, freelancer_wallet)
    VALUES ('Self Dealing', 5, 'Confirming', c1, w_client, w_client);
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

  -- Valid client insert as Confirming (v1). Only the copy of the blockchain opens it.
  INSERT INTO public.tasks (title, amount, status, client_id, client_wallet, freelancer_wallet, tx_hash)
  VALUES ('Verified Task', 5, 'Confirming', c1, w_client, w_free, repeat('a', 64))
  RETURNING id INTO t_id;

  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Available' WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'The client opened a payment without the blockchain copy'; END IF;

  SET LOCAL ROLE service_role;
  PERFORM public.apply_chain_copy(t_id, 100, '{"status":"Available","on_chain_task_id":8888}');
  SET LOCAL ROLE authenticated;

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

  -- The release is saved by the copy, never by the client, with or without a transaction link
  blocked := false;
  BEGIN
    UPDATE public.tasks SET status = 'Completed', release_tx_hash = repeat('b', 64), completed_at = now() WHERE id = t_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    blocked := true;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'The client marked a payment as released'; END IF;

  SET LOCAL ROLE service_role;
  PERFORM public.apply_chain_copy(t_id, 101, jsonb_build_object('status', 'Completed', 'release_tx_hash', repeat('b', 64), 'completed_at', now()));
  SET LOCAL ROLE authenticated;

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
  ALTER TABLE public.tasks DISABLE TRIGGER USER;
  INSERT INTO public.tasks (title, amount, status, client_id, freelancer_id, proof_attached, github_pr_url)
  VALUES ('Legacy Null Client', 3, 'Completed', NULL, f1, true, 'https://github.com/gigpay/demo/pull/2')
  RETURNING id INTO t_null_client;
  ALTER TABLE public.tasks ENABLE TRIGGER USER;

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
    VALUES ('Fake Contract', 5, 'Confirming', c1, 'CA3KPJIZIW5NOU52NX46WBG4EXGKISB3U4YXQSV37M65HZAY27U35DDM');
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
  INSERT INTO public.tasks (title, amount, status, client_id, contract_id, client_wallet, freelancer_wallet, tx_hash)
  VALUES ('Copied', 5, 'Confirming', c1, v2_contract, w_client, w_free, repeat('1', 64))
  RETURNING id INTO t_id;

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
  RESET ROLE;
  ALTER TABLE public.tasks DISABLE TRIGGER USER;
  UPDATE public.tasks SET client_id = f2 WHERE id = t_id;
  IF public.register_accept(t_id, repeat('4', 64), f2) THEN RAISE EXCEPTION 'The payment''s own client registered its accept'; END IF;
  UPDATE public.tasks SET client_id = c1 WHERE id = t_id;
  ALTER TABLE public.tasks ENABLE TRIGGER USER;
  SET LOCAL ROLE service_role;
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
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
  UPDATE public.tasks SET dispute_reason = 'Wrong file' WHERE id = t_id;
  SET LOCAL ROLE service_role;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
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

-- 8. Sprint 2 D3 (c), part 2: only the copy of the blockchain can change a payment's status
-- (20261229010000_lock_status_to_chain_copy.sql). Collects every failure, so one run shows all of them.
DO $$
DECLARE
  c1 CONSTANT uuid := '00000000-0000-4000-a000-000000000001';
  f1 CONSTANT uuid := '00000000-0000-4000-a000-000000000002';
  f2 CONSTANT uuid := '00000000-0000-4000-a000-000000000003';
  w_client CONSTANT text := 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  w_free   CONSTANT text := 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  w_other  CONSTANT text := 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
  v1_contract CONSTANT text := 'CAUU2O5Z3XPYEXPS4RNHSEEROBCF3BNUFLFL5XRCPAISV3B56SOB7RD3';
  v2_contract CONSTANT text := 'CATD5OZDEHMPZE77ZPYEAL37ZVKO3HTIZ66NSBTS4AQZF5EHJC5UEUPB';
  v2_open uuid;
  v2_active uuid;
  v2_paused uuid;
  v2_done uuid;
  v2_refunded uuid;
  v2_settled uuid;
  v1_confirming uuid;
  v1_open uuid;
  v1_active uuid;
  v1_paused uuid;
  v1_done uuid;
  -- Every field that comes from Stellar, or that says whose payment it is
  locked CONSTANT text[] := ARRAY[
    'on_chain_task_id = 770099', format('tx_hash = %L', repeat('8', 64)), format('client_wallet = %L', w_other),
    format('freelancer_wallet = %L', w_other), format('arbitrator_wallet = %L', w_other),
    'explorer_url = ''https://stellar.expert/explorer/testnet/tx/1''', 'accept_deadline = now() + interval ''9 days''',
    'delivery_deadline = now() + interval ''9 days''', 'review_window_secs = 1', 'review_deadline = now()',
    format('proof_hash = %L', repeat('8', 64)), format('disputed_by_wallet = %L', w_other),
    format('dispute_reason_hash = %L', repeat('8', 64)), format('release_tx_hash = %L', repeat('8', 64)),
    format('refund_tx_hash = %L', repeat('8', 64)), format('settlement_tx_hash = %L', repeat('8', 64)),
    'completed_at = now()', 'client_payout_stroops = 1', 'freelancer_payout_stroops = 1', 'proposal_nonce = 1',
    'chain_ledger = 999999999', 'amount = 1', 'created_at = now() - interval ''9 days''',
    format('freelancer_id = %L', f2), format('client_id = %L', f2), 'status = ''Completed''', 'status = ''Paid''',
    'status = ''Refunded''', 'status = ''Settled''', 'status = ''Available''', 'status = ''Confirming''', 'status = ''Failed'''
  ];
  v2_only CONSTANT text[] := ARRAY[
    'status = ''Under Review''', 'status = ''Disputed''', 'proof_attached = true', 'submitted_at = now()',
    'disputed_at = now()', format('disputed_by = %L', c1), 'dispute_resolved_at = now()',
    format('contract_id = %L', v1_contract), format('status = ''Completed'', release_tx_hash = %L', repeat('8', 64)),
    format('status = ''Settled'', settlement_tx_hash = %L, client_payout_stroops = 50000000, freelancer_payout_stroops = 0', repeat('8', 64))
  ];
  resume CONSTANT text := 'status = ''In Progress'', dispute_resolved_at = now() + interval ''1 minute''';
  own_words CONSTANT text := 'github_pr_url = ''https://github.com/gigpay/demo/pull/3'', doc_url = ''https://example.com/doc'', loom_url = ''https://example.com/video'', submission_notes = ''My notes''';
  failures text[] := '{}';
  attempt record;
  row_cnt int;
  told text;
  other_error text;
  n int;
BEGIN
  -- Payments made the real way: the client adds them, the copy opens them, and a registered accept attaches the freelancer
  FOR n IN 1..11 LOOP
    DECLARE
      new_id uuid;
      is_v1 boolean := n > 6;
      hash text := lpad(to_hex(n), 64, 'c');
      accept_hash text := lpad(to_hex(n), 64, 'd');
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);
      INSERT INTO public.tasks (title, amount, status, client_id, contract_id, client_wallet, freelancer_wallet, tx_hash)
      VALUES ('Lock ' || n, 5, 'Confirming', c1, CASE WHEN is_v1 THEN v1_contract ELSE v2_contract END, w_client, w_free, hash)
      RETURNING id INTO new_id;

      SET LOCAL ROLE service_role;
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      IF n <> 7 THEN
        PERFORM public.apply_chain_copy(new_id, 10, jsonb_build_object('status', 'Available', 'on_chain_task_id', 770000 + n));
      END IF;
      IF n BETWEEN 2 AND 6 THEN
        PERFORM public.register_accept(new_id, accept_hash, f1);
        PERFORM public.apply_chain_copy(new_id, 11, '{"status":"In Progress"}');
        PERFORM public.link_accepted_freelancer(new_id, accept_hash, now());
      ELSIF n >= 9 THEN
        SET LOCAL ROLE authenticated;
        PERFORM set_config('request.jwt.claims', json_build_object('sub', f1::text, 'role', 'authenticated')::text, true);
        UPDATE public.tasks SET freelancer_id = f1, status = 'In Progress' WHERE id = new_id;
        SET LOCAL ROLE service_role;
        PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      END IF;

      CASE n
        WHEN 1 THEN v2_open := new_id;
        WHEN 2 THEN v2_active := new_id;
        WHEN 3 THEN v2_paused := new_id;
          PERFORM public.apply_chain_copy(new_id, 12, jsonb_build_object('status', 'Disputed', 'disputed_at', now(), 'disputed_by', c1, 'disputed_by_wallet', w_client));
        WHEN 4 THEN v2_done := new_id;
          PERFORM public.apply_chain_copy(new_id, 12, '{"status":"Completed"}');
        WHEN 5 THEN v2_refunded := new_id;
          PERFORM public.apply_chain_copy(new_id, 12, '{"status":"Refunded"}');
        WHEN 6 THEN v2_settled := new_id;
          PERFORM public.apply_chain_copy(new_id, 12, '{"status":"Settled","client_payout_stroops":50000000,"freelancer_payout_stroops":0}');
        WHEN 7 THEN v1_confirming := new_id;
        WHEN 8 THEN v1_open := new_id;
        WHEN 9 THEN v1_active := new_id;
        WHEN 10 THEN v1_paused := new_id;
          SET LOCAL ROLE authenticated;
          PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);
          UPDATE public.tasks SET status = 'Disputed', dispute_reason = 'Check this', disputed_at = now(), disputed_by = c1::text WHERE id = new_id;
        WHEN 11 THEN v1_done := new_id;
          PERFORM public.apply_chain_copy(new_id, 12, '{"status":"Completed"}');
      END CASE;
    END;
  END LOOP;

  CREATE TEMP TABLE attempts (ord serial, who text, payment uuid, change text, allowed boolean) ON COMMIT DROP;

  -- Refused, for the client, the freelancer, the server key and the dashboard login
  INSERT INTO attempts (who, payment, change, allowed)
    SELECT w, p, l, false
      FROM unnest(ARRAY['client', 'freelancer', 'service_role', 'postgres']) w,
           unnest(ARRAY[v2_active, v1_active]) p, unnest(locked) l
     UNION ALL
    SELECT w, v2_active, l, false
      FROM unnest(ARRAY['client', 'freelancer', 'service_role', 'postgres']) w, unnest(v2_only) l
     UNION ALL -- a pause, on either contract: v2 resumes on Stellar, v1 only by the client who paused
    SELECT w, p, l, false
      FROM (VALUES ('client', v2_paused), ('freelancer', v2_paused), ('service_role', v2_paused), ('postgres', v2_paused),
                   ('freelancer', v1_paused), ('service_role', v1_paused), ('postgres', v1_paused)) x (w, p),
           unnest(ARRAY[resume, 'dispute_resolved_at = now()', 'disputed_at = null', 'status = ''Completed''']) l
     UNION ALL -- the pause note itself, on v1
    SELECT w, v1_active, 'status = ''Disputed'', disputed_at = now()', false
      FROM unnest(ARRAY['freelancer', 'service_role', 'postgres']) w
     UNION ALL -- opening a payment, or taking back one that ended
    SELECT w, p, 'status = ''Available''', false
      FROM unnest(ARRAY['client', 'service_role', 'postgres']) w, unnest(ARRAY[v1_confirming, v2_done, v2_refunded, v2_settled, v1_done]) p
     UNION ALL -- nothing changes on a payment that was refunded or split
    SELECT w, p, l, false
      FROM (VALUES ('client', 'title = ''x'''), ('client', 'dispute_reason = ''x'''), ('client', 'client_payout_stroops = 0'),
                   ('freelancer', own_words), ('freelancer', 'freelancer_payout_stroops = 5')) x (w, l),
           unnest(ARRAY[v2_refunded, v2_settled]) p
     UNION ALL -- attaching yourself to a v2 payment, and somebody else's v1 payment
    SELECT 'other freelancer', v2_open, l, false
      FROM unnest(ARRAY[format('freelancer_id = %L, status = ''In Progress''', f2), format('freelancer_id = %L', f2), own_words]) l
     UNION ALL
    VALUES ('other freelancer', v1_open, format('freelancer_id = %L, status = ''In Progress''', f1), false),
           ('client', v1_open, format('freelancer_id = %L, status = ''In Progress''', f1), false),
           ('client', v2_active, own_words, false),
           ('client', v1_active, own_words, false),
           ('freelancer', v2_active, 'title = ''x''', false),
           ('client', v2_done, 'dispute_reason = ''x''', false),
           ('freelancer', v2_done, 'dispute_reason = ''x''', false),
           ('service_role', v2_paused, 'dispute_reason = ''Our own words''', false),
           ('postgres', v2_active, 'submission_notes = ''Our own words''', false);

  -- Still allowed. These run after the refusals and in this order.
  INSERT INTO attempts (who, payment, change, allowed) VALUES
    ('freelancer', v2_active, own_words, true),
    ('client', v2_active, 'title = ''Clearer title''', true),
    ('client', v2_paused, 'dispute_reason = ''Wrong file''', true),
    ('freelancer', v2_paused, 'dispute_reason = ''My side''', true),
    ('freelancer', v2_done, own_words, true),
    ('other freelancer', v1_open, format('freelancer_id = %L, status = ''In Progress''', f2), true),
    ('client', v1_paused, resume, true),
    ('client', v1_active, 'status = ''Disputed'', dispute_reason = ''Check this'', disputed_at = now()', true),
    ('client', v1_active, resume, true),
    ('freelancer', v1_active, own_words || ', status = ''Under Review'', submitted_at = now(), proof_attached = true', true),
    ('freelancer', v1_done, own_words || ', submitted_at = now(), proof_attached = true, status = ''Under Review''', true),
    ('freelancer', v1_done, own_words || ' || ''!''', false),
    -- A data request: our team empties what names or describes a person
    ('service_role', v2_active, 'title = ''Removed'', client_id = null, freelancer_id = null, github_pr_url = null, doc_url = null, loom_url = null, submission_notes = null', true),
    ('postgres', v2_paused, 'dispute_reason = null, client_id = null, disputed_by = null', true);

  FOR attempt IN SELECT * FROM attempts ORDER BY ord LOOP
    IF attempt.who IN ('service_role', 'postgres') THEN
      EXECUTE format('SET LOCAL ROLE %I', attempt.who);
      PERFORM set_config('request.jwt.claims', CASE attempt.who WHEN 'service_role' THEN '{"role":"service_role"}' ELSE '' END, true);
    ELSE
      SET LOCAL ROLE authenticated;
      PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub',
        CASE attempt.who WHEN 'client' THEN c1 WHEN 'freelancer' THEN f1 ELSE f2 END)::text, true);
    END IF;

    told := null;
    other_error := null;
    row_cnt := 0;
    BEGIN
      EXECUTE format('UPDATE public.tasks SET %s WHERE id = %L', attempt.change, attempt.payment);
      GET DIAGNOSTICS row_cnt = ROW_COUNT;
    EXCEPTION
      WHEN insufficient_privilege THEN told := SQLERRM;
      WHEN OTHERS THEN other_error := SQLERRM;
    END;
    RESET ROLE;

    IF attempt.allowed AND row_cnt <> 1 THEN
      failures := failures || format('%s should be able to set %s: %s', attempt.who, attempt.change, coalesce(told, other_error, 'no row matched'));
    ELSIF NOT attempt.allowed AND told IS NULL THEN
      failures := failures || format('%s could set %s (%s)', attempt.who, attempt.change, coalesce(other_error, row_cnt || ' rows'));
    END IF;
  END LOOP;

  IF (SELECT status FROM public.tasks WHERE id = v1_done) <> 'Completed' THEN
    failures := failures || 'Late work reopened a released payment'::text;
  END IF;

  -- A new payment starts as Confirming with nothing filled in from Stellar, whoever adds it
  FOR attempt IN
    SELECT w.who, x.cols, x.vals
      FROM unnest(ARRAY['client', 'service_role', 'postgres']) w (who),
           (VALUES ('status', '''Available'''), ('status', '''Completed'''), ('on_chain_task_id', '770098'), ('chain_ledger', '999999999'),
                   ('explorer_url', '''https://stellar.expert/explorer/testnet/tx/1'''), ('proof_attached', 'true'),
                   ('release_tx_hash', format('%L', repeat('8', 64))), ('freelancer_id', format('%L', f1))) x (cols, vals)
  LOOP
    IF attempt.who = 'client' THEN
      SET LOCAL ROLE authenticated;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', c1::text, 'role', 'authenticated')::text, true);
    ELSE
      EXECUTE format('SET LOCAL ROLE %I', attempt.who);
      PERFORM set_config('request.jwt.claims', '', true);
    END IF;
    told := null;
    BEGIN
      IF attempt.cols = 'status' THEN
        EXECUTE format('INSERT INTO public.tasks (title, amount, client_id, status) VALUES (''New'', 5, %L, %s)', c1, attempt.vals);
      ELSE
        EXECUTE format('INSERT INTO public.tasks (title, amount, client_id, status, %I) VALUES (''New'', 5, %L, ''Confirming'', %s)', attempt.cols, c1, attempt.vals);
      END IF;
    EXCEPTION WHEN insufficient_privilege THEN
      told := SQLERRM;
    END;
    RESET ROLE;
    IF told IS NULL THEN
      failures := failures || format('%s could add a payment with %s = %s', attempt.who, attempt.cols, attempt.vals);
    END IF;
  END LOOP;

  -- Signed-in users read the task list and their own profile only
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', f2::text, 'role', 'authenticated')::text, true);
  IF NOT EXISTS (SELECT 1 FROM public.tasks WHERE id = v2_open) THEN failures := failures || 'A signed-in user can''t read the task list'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = f2) THEN failures := failures || 'A user can''t read their own profile'::text; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id <> f2) THEN failures := failures || 'A user could read another person''s profile'::text; END IF;
  RESET ROLE;

  -- Visitors have no read right, and no row rule lets them in if someone gives that right back
  IF has_any_column_privilege('anon', 'public.tasks', 'SELECT') OR has_any_column_privilege('anon', 'public.profiles', 'SELECT') THEN
    failures := failures || 'Visitors have a read right on tasks or profiles'::text;
  END IF;
  GRANT SELECT ON public.tasks, public.profiles TO anon;
  PERFORM set_config('request.jwt.claims', '{"role": "anon"}', true);
  SET LOCAL ROLE anon;
  IF EXISTS (SELECT 1 FROM public.tasks) THEN failures := failures || 'A row rule lets visitors read tasks'::text; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles) THEN failures := failures || 'A row rule lets visitors read profiles'::text; END IF;
  RESET ROLE;

  -- Nobody can log in as the copy's role or switch to it, and it can do nothing else
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gigpay_chain_copy') THEN
    failures := failures || 'The copy has no role of its own'::text;
  ELSE
    IF (SELECT rolcanlogin OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = 'gigpay_chain_copy') THEN
      failures := failures || 'The copy''s role can log in or skip the row rules'::text;
    END IF;
    FOREACH told IN ARRAY ARRAY['anon', 'authenticated', 'authenticator', 'service_role', 'postgres'] LOOP
      IF pg_has_role(told, 'gigpay_chain_copy', 'SET') OR pg_has_role(told, 'gigpay_chain_copy', 'USAGE') THEN
        failures := failures || format('%s can act as the copy', told);
      END IF;
    END LOOP;
    IF has_table_privilege('gigpay_chain_copy', 'public.tasks', 'INSERT, DELETE')
       OR has_any_column_privilege('gigpay_chain_copy', 'public.profiles', 'SELECT, UPDATE')
       OR has_column_privilege('gigpay_chain_copy', 'public.tasks', 'amount', 'UPDATE')
       OR has_schema_privilege('gigpay_chain_copy', 'public', 'CREATE') THEN
      failures := failures || 'The copy''s role has a right it doesn''t need'::text;
    END IF;
  END IF;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION E'% lock checks failed:\\n%', cardinality(failures), array_to_string(failures, E'\\n');
  END IF;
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
console.log('  ✅ All profile, pool/anon RLS, check constraints, escrow insert/update, dispute, Completed-immutability, Escrow v2 hardening, blockchain copy and status lock DB guards passed (rolled back cleanly).\n');
