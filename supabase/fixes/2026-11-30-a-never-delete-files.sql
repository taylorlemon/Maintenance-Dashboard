-- Fix A (2026-11-30): nothing that has a file attached can be deleted from the site.
--
-- Before this, three things erased uploaded files for good:
--   * deleting an expense removed its receipts,
--   * deleting a vendor contract removed the contract PDF,
--   * removing a vendor erased all its contract records (the files were left
--     behind with nothing pointing to them).
-- A stolen Editor or Admin password could have used those to wipe files.
--
-- Now, the same way work orders and cleanings are cancelled instead of deleted:
--   * expenses, vendor contracts and vendors are REMOVED with a reason. They
--     disappear from lists and totals but stay on record, stamped with who
--     removed them and when (set by the database, can't be faked), and can be
--     restored.
--   * nobody signed in to the site can delete a receipt, approval or contract
--     file any more. The rules that allowed it are gone.
--   * a vendor that has contracts can never be hard-deleted.
--
-- Not changed: permanently removing a whole company (Executive only, company
-- paused first) still deletes its files. It runs on the server, not through
-- these rules.
--
-- Safe to re-run. Rules follow the 2026-11-27 pattern ("to authenticated").

-- 1. The removal stamp on each table.
alter table expenses         add column if not exists removed_at timestamptz,
                             add column if not exists remove_reason text,
                             add column if not exists removed_by_name text;
alter table vendor_contracts add column if not exists removed_at timestamptz,
                             add column if not exists remove_reason text,
                             add column if not exists removed_by_name text;
alter table vendors          add column if not exists removed_at timestamptz,
                             add column if not exists remove_reason text,
                             add column if not exists removed_by_name text;

-- 2. One guard for all three tables. Only applies to changes made from the
--    site (signed-in people); server jobs are trusted.
create or replace function guard_removal() returns trigger
language plpgsql set search_path = public as $$
declare
  from_site boolean := current_user in ('authenticated', 'anon');
begin
  if not from_site then return new; end if;

  if tg_op = 'INSERT' then
    new.removed_at := null; new.remove_reason := null; new.removed_by_name := null;
    return new;
  end if;

  -- A contract's file and details are fixed once uploaded; the only change
  -- allowed from the site is removing or restoring it.
  if tg_table_name = 'vendor_contracts' then
    if new.vendor_id <> old.vendor_id or new.file_path <> old.file_path or new.file_name <> old.file_name
       or new.expires_on <> old.expires_on or new.uploaded_by is distinct from old.uploaded_by
       or new.uploaded_at <> old.uploaded_at
       or new.expiration_alert_sent_at is distinct from old.expiration_alert_sent_at then
      raise exception 'A contract can''t be changed after it''s uploaded. Remove it and upload a new one.';
    end if;
  end if;

  if new.removed_at is distinct from old.removed_at or new.remove_reason is distinct from old.remove_reason then
    -- Expenses could only ever be deleted by an Admin; removing keeps that.
    if tg_table_name = 'expenses' then
      if not can_admin_company(property_company(new.property_code)) then
        raise exception 'Only an Admin can remove or restore an expense.';
      end if;
    end if;
  end if;

  if new.removed_at is not null and old.removed_at is null then
    if coalesce(btrim(new.remove_reason), '') = '' then raise exception 'Say why it''s being removed.'; end if;
    new.remove_reason := btrim(new.remove_reason);
    new.removed_at := now();
    new.removed_by_name := coalesce(my_display_name(), 'StoneAnchor');
  elsif new.removed_at is null then
    new.remove_reason := null; new.removed_by_name := null;
  else
    new.removed_at := old.removed_at; new.remove_reason := old.remove_reason; new.removed_by_name := old.removed_by_name;
  end if;
  return new;
end $$;

drop trigger if exists guard_removal on expenses;
create trigger guard_removal before insert or update on expenses
  for each row execute function guard_removal();
drop trigger if exists guard_removal on vendor_contracts;
create trigger guard_removal before insert or update on vendor_contracts
  for each row execute function guard_removal();
drop trigger if exists guard_removal on vendors;
create trigger guard_removal before insert or update on vendors
  for each row execute function guard_removal();

-- 3. Contracts can now be updated (only to remove or restore them; the guard
--    above blocks everything else), by the same people who could delete them.
drop policy if exists "vendor_contracts updatable by editors" on vendor_contracts;
create policy "vendor_contracts updatable by editors" on vendor_contracts
  for update to authenticated
  using (can_edit_vendor_contracts(vendor_id))
  with check (can_edit_vendor_contracts(vendor_id));

-- 4. No more deleting from the site: expense and contract records, and the
--    receipt, approval and contract files themselves.
drop policy if exists "expenses deletable by editors" on expenses;
drop policy if exists "expenses deletable by admins" on expenses;
drop policy if exists "vendor_contracts deletable by editors" on vendor_contracts;
drop policy if exists "receipts deletable by editors" on storage.objects;
drop policy if exists "approvals deletable by editors" on storage.objects;
drop policy if exists "vendor-contracts deletable by editors" on storage.objects;

-- 5. A vendor with contracts (even removed ones) can't be hard-deleted; it has
--    to be removed instead. Vendors without contracts can still be deleted,
--    which the Add Vendor form uses to undo a half-finished add.
alter table vendor_contracts drop constraint if exists vendor_contracts_vendor_id_fkey;
alter table vendor_contracts add constraint vendor_contracts_vendor_id_fkey
  foreign key (vendor_id) references vendors(id) on delete restrict;
