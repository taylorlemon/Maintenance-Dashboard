-- Staff jobs, part A (2026-12-22): every Staff login gets a job —
-- Maintenance, Front desk or Housekeeping — set by an Admin in Admin → Users.
--
-- This part only adds the field. Nobody's access changes. Part B
-- (2026-12-22-b-staff-job-rules.sql) uses it to decide what each job sees and
-- who gets the 6 AM work-order email (security audit findings 20 and 21).
--
-- Who can set it: the existing "profiles writable by admins" rule, the same as
-- the role. Safe to re-run.

alter table profiles add column if not exists job text;

alter table profiles drop constraint if exists profiles_job_check;
alter table profiles add constraint profiles_job_check
  check (job is null or job in ('maintenance', 'front_desk', 'housekeeping'));

comment on column profiles.job is
  'Staff logins only: maintenance, front_desk or housekeeping. Decides what a Staff login sees and whether it gets the 6 AM work-order email. Empty = treated as housekeeping (the safest) once part B is on.';
