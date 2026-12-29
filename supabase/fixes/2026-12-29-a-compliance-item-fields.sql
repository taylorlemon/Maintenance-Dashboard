-- Step 3, part 1 (2026-12-29): owner, vendor, certificate number and expiration
-- date on list items (shown on compliance items).
--   * owner: an Admin, or an Editor with the building (never Staff); gets the
--     compliance emails later. Vendor: one of the company's vendors.
--   * certificate number and expiration date belong to the certificate attached
--     to this round. Checking off an item whose certificate expires in the future
--     makes the next round due on that expiration date (instead of old due date +
--     repeat). Owner and vendor carry to the next round; the certificate fields
--     start blank there (a new certificate is needed).
--   * every change shows in the item's history.
-- Run on Test first, then live.

alter table tasks add column if not exists owner_id uuid references profiles(id) on delete set null;
alter table tasks add column if not exists vendor_id uuid references vendors(id) on delete set null;
alter table tasks add column if not exists certificate_number text check (certificate_number is null or length(certificate_number) <= 200);
alter table tasks add column if not exists expires_on date;
create index if not exists tasks_owner_idx on tasks (owner_id) where owner_id is not null;

CREATE OR REPLACE FUNCTION public.guard_task_changes()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  from_site boolean := current_user in ('authenticated', 'anon');
  from_app boolean := current_user in ('authenticated', 'anon', 'service_role');
begin
  if tg_op = 'DELETE' then
    if from_app then raise exception 'Tasks can''t be deleted. Cancel it instead, with a reason.'; end if;
    return old;
  end if;

  new.room := btrim(new.room);
  new.title := btrim(coalesce(new.title, ''));
  new.certificate_number := nullif(btrim(new.certificate_number), '');

  -- An item's owner gets its compliance emails, so it must be an Admin, or an
  -- Editor with this building, at the building's company (never a Staff login).
  -- Its vendor must be one of the same company's vendors.
  if new.owner_id is not null and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id) then
    if not exists (select 1 from profiles p
                    where p.id = new.owner_id and p.company_id = property_company(new.property_code)
                      and (p.role = 'admin' or (p.role = 'editor' and exists (
                           select 1 from profile_properties pp where pp.profile_id = p.id and pp.property_code = new.property_code)))) then
      raise exception 'The owner must be an Admin, or an Editor with this building.';
    end if;
  end if;
  if new.vendor_id is not null and (tg_op = 'INSERT' or new.vendor_id is distinct from old.vendor_id) then
    if not exists (select 1 from vendors v where v.id = new.vendor_id and v.company_id = property_company(new.property_code)) then
      raise exception 'That vendor isn''t one of this company''s vendors.';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if from_site then
      new.created_at := now();
      new.placed_at := now();
      new.created_by := auth.uid();
      new.created_by_name := my_display_name();
      new.completed_at := null; new.completed_by := null; new.completed_by_name := null;
      new.cancelled_at := null; new.cancelled_by := null; new.cancelled_by_name := null; new.cancel_reason := null;
      new.previous_task_id := null; new.next_task_id := null; new.asana_gid := null;
    end if;
    if new.section_id is null then
      select id into new.section_id from task_sections
        where list_id = new.list_id and not archived order by sort_order, created_at limit 1;
    end if;
    return new;
  end if;

  -- UPDATE
  if from_app then
    if new.id <> old.id or new.property_code <> old.property_code
       or new.created_at is distinct from old.created_at
       or new.created_by is distinct from old.created_by
       or new.created_by_name is distinct from old.created_by_name
       or new.previous_task_id is distinct from old.previous_task_id
       or new.asana_gid is distinct from old.asana_gid then
      raise exception 'That part of a task''s record can''t be changed.';
    end if;
    if from_site then new.next_task_id := old.next_task_id; end if;

    -- Completing stamps the time now; reopening clears it (the original stays
    -- in task_events); anything else keeps the original.
    if new.completed_at is not null and old.completed_at is null then
      if from_site then
        new.completed_at := now(); new.completed_by := auth.uid(); new.completed_by_name := my_display_name();
      end if;
    elsif new.completed_at is null and old.completed_at is not null then
      new.completed_by := null; new.completed_by_name := null;
    else
      new.completed_at := old.completed_at; new.completed_by := old.completed_by; new.completed_by_name := old.completed_by_name;
    end if;

    if new.cancelled_at is not null and old.cancelled_at is null then
      if coalesce(btrim(new.cancel_reason), '') = '' then
        raise exception 'Say why the task is being cancelled.';
      end if;
      if from_site then
        new.cancelled_at := now(); new.cancelled_by := auth.uid(); new.cancelled_by_name := my_display_name();
      end if;
    elsif new.cancelled_at is null and old.cancelled_at is not null then
      new.cancelled_by := null; new.cancelled_by_name := null; new.cancel_reason := null;
    else
      new.cancelled_at := old.cancelled_at; new.cancelled_by := old.cancelled_by;
      new.cancelled_by_name := old.cancelled_by_name; new.cancel_reason := old.cancel_reason;
    end if;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.after_task_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  who uuid := auth.uid();
  -- auth.role() is who called the API (this function runs as its owner, so
  -- current_user can't tell): 'service_role' = a server function (the import).
  from_server boolean := coalesce(auth.role(), '') = 'service_role';
  who_name text := coalesce(my_display_name(), case when from_server then 'Asana import' else 'StoneAnchor' end);
  next_id uuid;
  base date;
  done_day date;
  tz text;
  old_section text;
  new_section text;
begin
  if tg_op = 'INSERT' then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name, created_at)
      values (new.id, new.property_code, 'created',
              case when new.previous_task_id is not null then 'Repeat of an earlier task' end,
              new.created_by, coalesce(new.created_by_name, who_name), new.created_at);
    if new.completed_at is not null then
      insert into task_events (task_id, property_code, event_type, actor_id, actor_name, created_at)
        values (new.id, new.property_code, 'completed', new.completed_by, new.completed_by_name, new.completed_at);
    end if;
    if new.cancelled_at is not null then
      insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name, created_at)
        values (new.id, new.property_code, 'cancelled', new.cancel_reason, new.cancelled_by, new.cancelled_by_name, new.cancelled_at);
    end if;
    return null;
  end if;

  -- What changed, in plain words.
  if new.completed_at is distinct from old.completed_at then
    if new.completed_at is not null then
      insert into task_events (task_id, property_code, event_type, actor_id, actor_name, created_at)
        values (new.id, new.property_code, 'completed', new.completed_by, new.completed_by_name, new.completed_at);
    else
      insert into task_events (task_id, property_code, event_type, actor_id, actor_name)
        values (new.id, new.property_code, 'reopened', who, who_name);
    end if;
  end if;
  if new.cancelled_at is distinct from old.cancelled_at then
    if new.cancelled_at is not null then
      insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name, created_at)
        values (new.id, new.property_code, 'cancelled', new.cancel_reason, new.cancelled_by, coalesce(new.cancelled_by_name, who_name), new.cancelled_at);
    else
      insert into task_events (task_id, property_code, event_type, actor_id, actor_name)
        values (new.id, new.property_code, 'restored', who, who_name);
    end if;
  end if;
  if new.section_id is distinct from old.section_id then
    select name into old_section from task_sections where id = old.section_id;
    select name into new_section from task_sections where id = new.section_id;
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'moved',
              coalesce(old_section, '(none)') || ' → ' || coalesce(new_section, '(none)'), who, who_name);
  end if;
  if new.list_id is distinct from old.list_id then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'moved',
              'List: ' || coalesce((select name from task_lists where id = old.list_id), '?')
              || ' → ' || coalesce((select name from task_lists where id = new.list_id), '?'), who, who_name);
  end if;
  if new.room is distinct from old.room then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited', 'Room / location: ' || old.room || ' → ' || new.room, who, who_name);
  end if;
  if new.title is distinct from old.title then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited', 'Work order: "' || old.title || '" → "' || new.title || '"', who, who_name);
  end if;
  if new.details is distinct from old.details then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited', 'Description was: "' || old.details || '"', who, who_name);
  end if;
  if new.due_date is distinct from old.due_date then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited',
              'Due date: ' || coalesce(old.due_date::text, 'none') || ' → ' || coalesce(new.due_date::text, 'none'), who, who_name);
  end if;
  if new.urgent is distinct from old.urgent then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited', case when new.urgent then 'Marked urgent' else 'No longer urgent' end, who, who_name);
  end if;
  if new.owner_id is distinct from old.owner_id then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited', 'Owner: '
              || coalesce((select coalesce(nullif(btrim(full_name), ''), email) from profiles where id = old.owner_id), 'none') || ' → '
              || coalesce((select coalesce(nullif(btrim(full_name), ''), email) from profiles where id = new.owner_id), 'none'), who, who_name);
  end if;
  if new.vendor_id is distinct from old.vendor_id then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited', 'Vendor: '
              || coalesce((select name from vendors where id = old.vendor_id), 'none') || ' → '
              || coalesce((select name from vendors where id = new.vendor_id), 'none'), who, who_name);
  end if;
  if new.certificate_number is distinct from old.certificate_number then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited',
              'Certificate number: ' || coalesce(old.certificate_number, 'none') || ' → ' || coalesce(new.certificate_number, 'none'), who, who_name);
  end if;
  if new.expires_on is distinct from old.expires_on then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited',
              'Expires: ' || coalesce(old.expires_on::text, 'none') || ' → ' || coalesce(new.expires_on::text, 'none'), who, who_name);
  end if;
  if new.recurrence is distinct from old.recurrence then
    insert into task_events (task_id, property_code, event_type, detail, actor_id, actor_name)
      values (new.id, new.property_code, 'edited',
              case when new.recurrence is null then 'Stopped repeating' else 'Repeat changed' end, who, who_name);
  end if;

  -- A repeating task was just checked off: make the next one (unless it
  -- already made one that's still live — e.g. checked, undone, checked again).
  -- (Not when the Asana import marks a task done: Asana already made the next one.)
  -- An item whose certificate expires in the future also gets a next round,
  -- due the day the certificate expires (2026-12-29): that beats "old due date
  -- plus the repeat", which drifts away from the real renewal date.
  select time_zone into tz from properties where code = new.property_code;
  done_day := (coalesce(new.completed_at, now()) at time zone coalesce(tz, 'America/Denver'))::date;
  if old.completed_at is null and new.completed_at is not null and not from_server
     and (new.recurrence is not null or new.expires_on > done_day) and new.cancelled_at is null
     and (new.next_task_id is null
          or exists (select 1 from tasks where id = new.next_task_id and cancelled_at is not null)) then
    base := coalesce(new.due_date, done_day);
    insert into tasks (property_code, list_id, section_id, room, title, details, due_date, urgent,
                       recurrence, project_id, created_by, created_by_name, previous_task_id, placed_at,
                       owner_id, vendor_id)
      values (new.property_code, new.list_id, new.section_id, new.room, new.title, new.details,
              case when new.expires_on > done_day then new.expires_on else task_next_due(base, new.recurrence) end,
              new.urgent, new.recurrence, new.project_id,
              who, who_name, new.id, new.placed_at, new.owner_id, new.vendor_id)
      returning id into next_id;
    update tasks set next_task_id = next_id where id = new.id;
  end if;

  -- Reopened (e.g. Undo after a mis-tap): the repeat it made is cancelled, not
  -- deleted, as long as nobody has started on it yet.
  if old.completed_at is not null and new.completed_at is null and new.next_task_id is not null then
    update tasks set cancelled_at = now(), cancelled_by_name = 'StoneAnchor',
                     cancel_reason = 'The task before it was reopened'
      where id = new.next_task_id and completed_at is null and cancelled_at is null
        and not exists (select 1 from task_notes where task_id = new.next_task_id)
        and not exists (select 1 from task_photos where task_id = new.next_task_id);
  end if;

  return null;
end;
$function$;
