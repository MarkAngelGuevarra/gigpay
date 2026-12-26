-- Runs the copy job every minute on the live project. Run once, by hand, after the function is deployed.
-- Kept out of supabase/migrations on purpose, so a local or test database never calls the live site.
-- The call carries no key: the job takes no input, and chain_copy_start() limits how often it can run.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.schedule('copy-escrow-status', '* * * * *', $$
  select net.http_post(
    url := 'https://gulshfticoirrpuohdxk.supabase.co/functions/v1/copy-escrow-status',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$$);

-- Keeps the scheduler's own log to one week.
select cron.schedule('copy-escrow-status-log-cleanup', '17 3 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
$$);

-- To switch the job off:
--   select cron.unschedule('copy-escrow-status');
--   select cron.unschedule('copy-escrow-status-log-cleanup');
