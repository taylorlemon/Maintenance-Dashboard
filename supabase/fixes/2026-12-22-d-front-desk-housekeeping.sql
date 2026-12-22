-- Front desk does housekeeping too (2026-12-22, Taylor): every Staff job —
-- Maintenance, Front desk and Housekeeping — can see and work the
-- Housekeeping screen, as before part B. Replaces can_do_housekeeping from
-- 2026-12-22-b-staff-job-rules.sql; everything else there is unchanged.
-- Safe to re-run.

create or replace function can_do_housekeeping(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select can_work_tasks(p_code);
$$;
