-- Staff jobs, part B (2026-12-22): what each Staff job can see and do.
-- Closes security audit findings 20 and 21. Needs part A (the profiles.job field).
--
--                    Maintenance     Front desk         Housekeeping
--   Work Orders      see + work      see + work         can't see; "Report a problem"
--                                                       still sends one in (below)
--   PM               see + work      —                  —
--   Room Turns       see + work      see only           —
--   Housekeeping     yes             yes (2026-12-22-d) yes
--   Room equipment   edit            see                see
--   6 AM email       yes (in the tasks-digest function, when the building's switch is on)
--
-- A Staff login with no job is treated as Housekeeping, the safest.
-- Admins, Editors, Viewers and the Executive are unaffected: every change
-- below only narrows what a Staff login gets.
--
-- Undo: 2026-12-22-c-undo-staff-job-rules.sql puts the old rules back.
-- Safe to re-run.

-- ── Whose job is it ─────────────────────────────────────────────────────────

create or replace function my_staff_job() returns text
language sql stable security definer set search_path = public as $$
  select case when role = 'staff' then coalesce(job, 'housekeeping') end
    from profiles where id = auth.uid();
$$;
revoke all on function my_staff_job() from public, anon;
grant execute on function my_staff_job() to authenticated;

-- ── Task lists ──────────────────────────────────────────────────────────────

-- The lists a Staff login can SEE (used by can_read_list, unchanged).
create or replace function staff_list_kinds() returns text[]
language sql stable security definer set search_path = public as $$
  select case my_staff_job()
    when 'maintenance' then array['work_orders', 'pm', 'room_turns']
    when 'front_desk'  then array['work_orders', 'room_turns']
    else '{}'::text[]
  end;
$$;

-- The lists a Staff login can WORK (add, edit, check off, notes, photos).
create or replace function staff_work_kinds() returns text[]
language sql stable security definer set search_path = public as $$
  select case my_staff_job()
    when 'maintenance' then array['work_orders', 'pm', 'room_turns']
    when 'front_desk'  then array['work_orders']
    else '{}'::text[]
  end;
$$;

create or replace function can_work_list(l_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from task_lists l where l.id = l_id
    and can_work_tasks(l.property_code)
    and (not is_staff() or l.kind = any(staff_work_kinds())));
$$;

-- ── "Report a problem" from Housekeeping ────────────────────────────────────
-- Puts a work order on the building's Work Orders list for anyone who works
-- there (housekeepers included), without being able to read that list.

create or replace function report_room_problem(p_code text, p_room text, p_title text) returns void
language plpgsql security definer set search_path = public as $$
declare
  l_id uuid;
begin
  if not can_work_tasks(p_code) then raise exception 'You don''t work at this building.'; end if;
  if btrim(coalesce(p_room, '')) = '' or btrim(coalesce(p_title, '')) = '' then
    raise exception 'Say which room and what the problem is.';
  end if;
  select id into l_id from task_lists
   where property_code = p_code and kind = 'work_orders' and not archived
   order by sort_order limit 1;
  if l_id is null then raise exception 'This building doesn''t have a Work Orders list yet.'; end if;
  insert into tasks (property_code, list_id, room, title, created_by, created_by_name)
  values (p_code, l_id, btrim(p_room), left(btrim(p_title), 500), auth.uid(), my_display_name());
end;
$$;
revoke all on function report_room_problem(text, text, text) from public, anon;
grant execute on function report_room_problem(text, text, text) to authenticated;

-- ── Housekeeping: Maintenance and Housekeeping jobs only ────────────────────

create or replace function can_do_housekeeping(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select can_work_tasks(p_code) and (not is_staff() or my_staff_job() in ('maintenance', 'housekeeping'));
$$;
revoke all on function can_do_housekeeping(text) from public, anon;
grant execute on function can_do_housekeeping(text) to authenticated;

alter policy "cleaning_schedules insertable by workers" on cleaning_schedules
  with check (can_do_housekeeping(property_code));
alter policy "cleaning_schedules updatable by workers" on cleaning_schedules
  using (can_do_housekeeping(property_code)) with check (can_do_housekeeping(property_code));
alter policy "cleanings insertable by workers" on cleanings
  with check (can_do_housekeeping(property_code));
alter policy "cleanings updatable by workers" on cleanings
  using (can_do_housekeeping(property_code)) with check (can_do_housekeeping(property_code));

-- ── Room equipment: Maintenance only, among Staff ───────────────────────────

create or replace function can_edit_equipment(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select can_work_tasks(p_code) and (not is_staff() or my_staff_job() = 'maintenance');
$$;
revoke all on function can_edit_equipment(text) from public, anon;
grant execute on function can_edit_equipment(text) to authenticated;

alter policy "room_equipment insertable by workers" on room_equipment
  with check (can_edit_equipment(property_code));
alter policy "room_equipment updatable by workers" on room_equipment
  using (can_edit_equipment(property_code)) with check (can_edit_equipment(property_code));
