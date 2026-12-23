-- Off-site backup schedule (2026-12-23). LIVE ONLY (the address below is the
-- live project). Needs 2026-12-23-a-offsite-backup.sql, the offsite-backup
-- function deployed, and the four R2_ secrets saved. Safe to re-run.
--
--   offsite-backup-files   every hour at :25 — copy any new files
--   offsite-backup-data    every night at 09:15 UTC (2:15 AM Utah in winter,
--                          3:15 AM in summer) — dated copy of all the data
--   offsite-backup-verify  Sundays at 09:45 UTC — read 25 random files back
--                          from Cloudflare and compare them with the originals
-- A failure in any of them reaches the Executive through the job watcher.

do $$
declare j text;
begin
  foreach j in array array['offsite-backup-files', 'offsite-backup-data', 'offsite-backup-verify'] loop
    if exists (select 1 from cron.job where jobname = j) then perform cron.unschedule(j); end if;
  end loop;
end $$;

select cron.schedule('offsite-backup-files', '25 * * * *', $$
  select net.http_post(
    url := 'https://yjrcosafkymedmownfny.functions.supabase.co/offsite-backup',
    headers := jsonb_build_object(
      'x-stats-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'work_order_stats_secret'),
      'Content-Type', 'application/json'),
    body := '{"job":"files"}'::jsonb,
    timeout_milliseconds := 150000);
$$);

select cron.schedule('offsite-backup-data', '15 9 * * *', $$
  select net.http_post(
    url := 'https://yjrcosafkymedmownfny.functions.supabase.co/offsite-backup',
    headers := jsonb_build_object(
      'x-stats-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'work_order_stats_secret'),
      'Content-Type', 'application/json'),
    body := '{"job":"data"}'::jsonb,
    timeout_milliseconds := 150000);
$$);

select cron.schedule('offsite-backup-verify', '45 9 * * 0', $$
  select net.http_post(
    url := 'https://yjrcosafkymedmownfny.functions.supabase.co/offsite-backup',
    headers := jsonb_build_object(
      'x-stats-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'work_order_stats_secret'),
      'Content-Type', 'application/json'),
    body := '{"job":"verify","sample":25}'::jsonb,
    timeout_milliseconds := 150000);
$$);
