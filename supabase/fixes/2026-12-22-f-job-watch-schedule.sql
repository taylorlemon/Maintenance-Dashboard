-- Job watch schedule (2026-12-22): every hour at :40 — after the :00 and
-- :10 jobs have answered — record any failed or late jobs, then call the
-- job-watch function to email the Executive about anything new.
-- Needs 2026-12-22-e-job-watch.sql and the job-watch function deployed.
-- LIVE ONLY (the address below is the live project). Safe to re-run.

select cron.unschedule('job-watch')
  where exists (select 1 from cron.job where jobname = 'job-watch');

select cron.schedule(
  'job-watch',
  '40 * * * *',
  $$
  select job_watch_collect();
  select net.http_post(
    url := 'https://yjrcosafkymedmownfny.functions.supabase.co/job-watch',
    headers := jsonb_build_object(
      'x-stats-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'work_order_stats_secret'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
