-- Daily 6am work order email: an on/off switch for each building.
--
-- 2026-12-11: the daily email (tasks-digest, scheduled as 'tasks-daily-email')
-- was causing problems, so it was paused. This adds a per-building switch so
-- it can be turned back on one building at a time from Admin → Facilities
-- (the Executive flips it; the existing "properties updatable by executive"
-- rule already covers that, so no new rules are needed).
--
-- Every building starts OFF. Turning the schedule back on doesn't send
-- anything until a building's switch is ticked.
--
-- Safe to re-run. Run on LIVE before deploying the updated tasks-digest
-- function (it reads this column).

alter table properties add column if not exists daily_email boolean not null default false;

comment on column properties.daily_email is
  'Send this building''s daily 6am work order email (tasks-digest). Off by default.';
