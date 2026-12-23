-- Job watch (2026-12-22, build plan step 1d): an email when an automatic job
-- fails or stops running. The contract alerts failed for about two months
-- (August–October 2026) without anyone noticing, because the scheduler only
-- records "I sent the request", not whether the job worked.
--
-- How it works:
--   * Every hour, job_watch_collect() looks at the jobs' replies (kept by the
--     database for about 6 hours) and records any that failed: an error
--     status, a timeout, no answer, or a reply saying "ok": false. It also
--     records any scheduled job that hasn't run within its normal gap
--     (hourly 2 hours, daily 26 hours, weekly 8 days, monthly 32 days).
--   * The same hourly job then calls the job-watch server function, which
--     emails the Executive login(s) about anything new, and on Monday
--     mornings sends a short "all jobs ran fine" note (if that note stops
--     arriving, the watcher itself is broken).
--
-- Only the database and the server functions can read these tables (no
-- rules for signed-in people). Safe to re-run.

create table if not exists job_watch_problems (
  id bigint generated always as identity primary key,
  found_at timestamptz not null default now(),
  happened_at timestamptz not null,
  job_name text not null,            -- the scheduled job, or a best guess from the time
  kind text not null check (kind in ('failed', 'late')),
  detail text not null default '',
  response_id bigint unique,         -- the reply it came from (so it's recorded once)
  alerted_at timestamptz
);
alter table job_watch_problems enable row level security;

-- One row per Monday note, so it's sent once a week.
create table if not exists job_watch_heartbeats (
  week_start date primary key,
  sent_at timestamptz not null default now()
);
alter table job_watch_heartbeats enable row level security;

-- How long a job can go without running before it counts as late, from its
-- schedule ("m h dom mon dow").
create or replace function job_watch_max_gap(p_schedule text) returns interval
language sql immutable as $$
  select case
    when split_part(p_schedule, ' ', 2) = '*' then interval '2 hours'                       -- hourly
    when split_part(p_schedule, ' ', 3) <> '*' then interval '32 days'                      -- monthly
    when split_part(p_schedule, ' ', 5) <> '*' then interval '8 days'                       -- weekly
    else interval '26 hours'                                                                -- daily
  end;
$$;

-- Does a reply say "ok": false? (A garbled reply counts as not saying so.)
create or replace function job_watch_says_not_ok(p_content text) returns boolean
language plpgsql immutable as $$
begin
  return p_content like '{%' and (p_content::jsonb ->> 'ok') = 'false';
exception when others then
  return false;
end;
$$;

create or replace function job_watch_collect() returns int
language plpgsql security definer set search_path = public, cron, net as $$
declare
  added int := 0; n int;
begin
  -- 1. Replies that weren't OK. The reply doesn't say which job sent the
  --    request, so it's matched to the job(s) that started up to 3 minutes before.
  insert into job_watch_problems (happened_at, job_name, kind, detail, response_id)
  select r.created,
         coalesce((select string_agg(distinct j.jobname, ' or ')
                     from cron.job_run_details d join cron.job j on j.jobid = d.jobid
                    where d.start_time between r.created - interval '3 minutes' and r.created
                      and j.command ilike '%net.http_post%'), 'unknown job'),
         'failed',
         case
           when r.timed_out then 'No answer in time (timed out).'
           when r.error_msg is not null then 'Could not reach it: ' || left(r.error_msg, 300)
           else 'Answered ' || coalesce(r.status_code::text, '?') || ': ' || left(coalesce(r.content, ''), 400)
         end,
         r.id
    from net._http_response r
   where (r.timed_out or r.error_msg is not null or r.status_code is null or r.status_code >= 400
          or job_watch_says_not_ok(r.content))
     and not exists (select 1 from job_watch_problems p where p.response_id = r.id);
  get diagnostics n = row_count; added := added + n;

  -- 2. Scheduled runs the scheduler itself marked failed (in the last 2 hours).
  insert into job_watch_problems (happened_at, job_name, kind, detail)
  select d.start_time, j.jobname, 'failed', 'The scheduler reported: ' || left(coalesce(d.return_message, ''), 300)
    from cron.job_run_details d join cron.job j on j.jobid = d.jobid
   where d.status = 'failed' and d.start_time > now() - interval '2 hours'
     and not exists (select 1 from job_watch_problems p
                      where p.job_name = j.jobname and p.kind = 'failed' and p.happened_at = d.start_time);
  get diagnostics n = row_count; added := added + n;

  -- 3. Jobs that haven't run within their normal gap (once a day per job).
  insert into job_watch_problems (happened_at, job_name, kind, detail)
  select now(), j.jobname, 'late',
         'Hasn''t run since ' || coalesce(to_char(last.t at time zone 'America/Denver', 'Mon DD at HH12:MI AM') || ' (Utah time)', 'it was scheduled') ||
         '. It normally runs at least every ' || job_watch_max_gap(j.schedule) || '.'
    from cron.job j
    left join lateral (select max(d.start_time) as t from cron.job_run_details d
                        where d.jobid = j.jobid and d.status = 'succeeded') last on true
   where j.active
     and coalesce(last.t, '-infinity'::timestamptz) < now() - job_watch_max_gap(j.schedule)
     -- a brand-new job with no runs yet isn't late until its first gap has passed
     and (last.t is not null or exists (select 1 from cron.job_run_details d where d.jobid = j.jobid))
     and not exists (select 1 from job_watch_problems p
                      where p.job_name = j.jobname and p.kind = 'late' and p.found_at > now() - interval '24 hours');
  get diagnostics n = row_count; added := added + n;

  return added;
end;
$$;

revoke all on function job_watch_collect() from public, anon, authenticated;
revoke all on function job_watch_max_gap(text) from public, anon, authenticated;
revoke all on function job_watch_says_not_ok(text) from public, anon, authenticated;
