-- UNDO for 2026-12-22-b-staff-job-rules.sql: puts back the rules from before
-- Staff jobs, where every Staff login sees and works Work Orders, PM and Room
-- Turns, does housekeeping and edits room equipment. Only run this if part B
-- causes a problem. The job field itself (part A) stays.
-- The page's "Report a problem" uses report_room_problem, so that's kept.

create or replace function staff_list_kinds() returns text[]
language sql stable security definer set search_path = public as $$
  select array['work_orders', 'pm', 'room_turns'];
$$;

create or replace function can_work_list(l_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from task_lists l where l.id = l_id
    and can_work_tasks(l.property_code)
    and (not is_staff() or l.kind = any(array['work_orders', 'pm', 'room_turns'])));
$$;

alter policy "cleaning_schedules insertable by workers" on cleaning_schedules
  with check (can_work_tasks(property_code));
alter policy "cleaning_schedules updatable by workers" on cleaning_schedules
  using (can_work_tasks(property_code)) with check (can_work_tasks(property_code));
alter policy "cleanings insertable by workers" on cleanings
  with check (can_work_tasks(property_code));
alter policy "cleanings updatable by workers" on cleanings
  using (can_work_tasks(property_code)) with check (can_work_tasks(property_code));
alter policy "room_equipment insertable by workers" on room_equipment
  with check (can_work_tasks(property_code));
alter policy "room_equipment updatable by workers" on room_equipment
  using (can_work_tasks(property_code)) with check (can_work_tasks(property_code));
