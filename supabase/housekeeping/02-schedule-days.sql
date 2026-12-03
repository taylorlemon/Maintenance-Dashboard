-- ── Housekeeping: a schedule can be on several days of the week ─────────────
-- Run after 01-housekeeping.sql. Safe to re-run. (2026-12-03)
--
-- Before: one schedule = one weekday ("Tuesdays, every 2 weeks").
-- Now:    one schedule = any set of weekdays: every day, Mon–Fri, Mon/Wed/Fri…
--
--   cleaning_schedules.weekdays  e.g. {1,2,3,4,5,6,7} = every day (1 = Monday … 7 = Sunday)
--   cleaning_schedules.weekday   kept, always the first of `weekdays`, so an
--                                older copy of the page still works
--
-- "Every 2 / 4 weeks" counts whole Monday–Sunday weeks from the week the
-- schedule starts in. For the one-day schedules that already exist this gives
-- exactly the same days as before.
--
-- Nothing here touches the access rules, so the 2026-11-27 speed-ups stay.

alter table cleaning_schedules add column if not exists weekdays int[];
update cleaning_schedules set weekdays = array[weekday] where weekdays is null;
alter table cleaning_schedules alter column weekdays set not null;
alter table cleaning_schedules drop constraint if exists cleaning_schedules_weekdays_check;
alter table cleaning_schedules add constraint cleaning_schedules_weekdays_check
  check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[1,2,3,4,5,6,7]);

-- Same as 01-housekeeping.sql, plus: tidy `weekdays` (sorted, no repeats),
-- fill it from `weekday` when an older page only sends that, and keep
-- `weekday` = the first day.
create or replace function guard_cleaning_schedule_changes() returns trigger
language plpgsql set search_path = public as $$
declare
  from_site boolean := current_user in ('authenticated', 'anon');
  from_app boolean := current_user in ('authenticated', 'anon', 'service_role');
begin
  if tg_op = 'DELETE' then
    if from_app then raise exception 'Schedules can''t be deleted. Stop it instead.'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.weekdays is null or cardinality(new.weekdays) = 0 then new.weekdays := array[new.weekday]; end if;
  elsif new.weekdays is not distinct from old.weekdays and new.weekday is distinct from old.weekday then
    new.weekdays := array[new.weekday];
  end if;
  new.weekdays := (select array_agg(distinct d order by d) from unnest(new.weekdays) d where d is not null);
  if new.weekdays is null or not (new.weekdays <@ array[1,2,3,4,5,6,7]) then
    raise exception 'Pick at least one day of the week.';
  end if;
  new.weekday := new.weekdays[1];

  new.notes := btrim(coalesce(new.notes, ''));
  if (select property_code from rooms where id = new.room_id) is distinct from new.property_code then
    raise exception 'That room is in a different building.';
  end if;
  if (select company_id from cleaning_types where id = new.cleaning_type_id) is distinct from property_company(new.property_code) then
    raise exception 'That cleaning type belongs to another company.';
  end if;
  if not housekeeper_ok(new.housekeeper_id, new.property_code) then
    raise exception 'That person isn''t in this company.';
  end if;
  if tg_op = 'INSERT' then
    if from_site then
      new.created_at := now(); new.created_by := auth.uid(); new.created_by_name := my_display_name();
      new.archived_at := null;
    end if;
    return new;
  end if;
  if from_app and (new.id <> old.id or new.room_id <> old.room_id or new.property_code <> old.property_code
     or new.created_at is distinct from old.created_at or new.created_by is distinct from old.created_by
     or new.created_by_name is distinct from old.created_by_name) then
    raise exception 'That part of a schedule can''t be changed.';
  end if;
  if old.archived_at is not null and from_app and new.archived_at is distinct from old.archived_at then
    raise exception 'A stopped schedule stays stopped. Add a new one instead.';
  end if;
  if old.archived_at is null and new.archived_at is not null and from_site then new.archived_at := now(); end if;
  return new;
end;
$$;

-- Same as 01-housekeeping.sql, but a change of days compares the whole set.
create or replace function after_cleaning_schedule_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone coalesce((select time_zone from properties where code = new.property_code), 'America/Denver'))::date;
begin
  if new.archived_at is not null and old.archived_at is null then
    update cleanings set cancelled_at = now(), cancel_reason = 'Schedule stopped', cancelled_by_name = coalesce(my_display_name(), 'StoneAnchor')
     where schedule_id = new.id and clean_date >= today and started_at is null and finished_at is null
       and skipped_at is null and cancelled_at is null;
    return null;
  end if;
  if new.housekeeper_id is distinct from old.housekeeper_id or new.cleaning_type_id <> old.cleaning_type_id then
    update cleanings set housekeeper_id = new.housekeeper_id, cleaning_type_id = new.cleaning_type_id
     where schedule_id = new.id and clean_date >= today and started_at is null and finished_at is null
       and skipped_at is null and cancelled_at is null
       and housekeeper_id is not distinct from old.housekeeper_id;   -- leave ones already reassigned for the day
  end if;
  -- Changed days or frequency: upcoming cleanings that no longer fit are cancelled.
  if new.weekdays is distinct from old.weekdays or new.interval_weeks <> old.interval_weeks or new.start_date <> old.start_date then
    update cleanings set cancelled_at = now(), cancel_reason = 'Schedule changed', cancelled_by_name = coalesce(my_display_name(), 'StoneAnchor')
     where schedule_id = new.id and clean_date >= today and started_at is null and finished_at is null
       and skipped_at is null and cancelled_at is null;
  end if;
  return null;
end;
$$;

-- Is a schedule due on a day? One of its weekdays, on or after its start, in
-- one of its weeks (every 1 / 2 / 4 weeks, counted from the Monday of the
-- week it starts in).
create or replace function schedule_due_on(p_weekdays int[], p_start date, p_every int, p_day date) returns boolean
language sql immutable as $$
  select p_day >= p_start
     and extract(isodow from p_day)::int = any(p_weekdays)
     and ((p_day - (p_start - (extract(isodow from p_start)::int - 1))) / 7) % p_every = 0;
$$;

create or replace function ensure_cleanings(p_code text, p_date date) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  tz text := coalesce((select time_zone from properties where code = p_code), 'America/Denver');
begin
  if not (can_see_property(p_code) or can_work_tasks(p_code)) then
    raise exception 'Not allowed.';
  end if;
  insert into cleanings (property_code, room_id, schedule_id, clean_date, cleaning_type_id, housekeeper_id, created_by_name)
  select s.property_code, s.room_id, s.id, p_date, s.cleaning_type_id, s.housekeeper_id, 'Schedule'
    from cleaning_schedules s
    join rooms r on r.id = s.room_id and r.archived_at is null
   where s.property_code = p_code
     and s.archived_at is null
     and schedule_due_on(s.weekdays, s.start_date, s.interval_weeks, p_date)
     and p_date >= (s.created_at at time zone tz)::date
  on conflict (schedule_id, clean_date) where schedule_id is not null do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function ensure_cleanings_range(p_code text, p_from date, p_to date) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  tz text := coalesce((select time_zone from properties where code = p_code), 'America/Denver');
  last_day date := least(p_to, (now() at time zone tz)::date);
begin
  if not (can_see_property(p_code) or can_work_tasks(p_code)) then
    raise exception 'Not allowed.';
  end if;
  if p_from > last_day then return 0; end if;
  if last_day - p_from > 400 then raise exception 'That range is too long.'; end if;
  insert into cleanings (property_code, room_id, schedule_id, clean_date, cleaning_type_id, housekeeper_id, created_by_name)
  select s.property_code, s.room_id, s.id, d::date, s.cleaning_type_id, s.housekeeper_id, 'Schedule'
    from cleaning_schedules s
    join rooms r on r.id = s.room_id and r.archived_at is null
    cross join generate_series(greatest(p_from, s.start_date), last_day, interval '1 day') d
   where s.property_code = p_code
     and s.archived_at is null
     and schedule_due_on(s.weekdays, s.start_date, s.interval_weeks, d::date)
     and d::date >= (s.created_at at time zone tz)::date
  on conflict (schedule_id, clean_date) where schedule_id is not null do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function schedule_due_on(int[], date, int, date) from public, anon;
grant execute on function schedule_due_on(int[], date, int, date) to authenticated;
