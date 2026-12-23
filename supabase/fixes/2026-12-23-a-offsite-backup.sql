-- Off-site backup (build plan step 2, 2026-12-23).
--
-- Supports the offsite-backup function, which copies every stored file and a
-- nightly copy of all the data to a locked Cloudflare R2 bucket. This script
-- only adds bookkeeping and read helpers; it changes nothing existing.
--
--   offsite_backup_files  which files have already been copied (so each night
--                         copies only new or changed ones)
--   offsite_backup_runs   one row per run: what was copied, or what went wrong
--   backup_list_files()   every stored file (bucket, name, size, last change)
--   backup_table_names()  the data tables to export
--   backup_table_json(t)  one table's rows as JSON
--   backup_schema_json()  how the database is built (columns, rules, functions)
--
-- None of this is reachable by signed-in people or the public: no table
-- policies, and the functions are revoked from everyone except the server's
-- own key (service_role), which only the backup function uses.
-- Safe to re-run. Apply to Test first, then live.

create table if not exists offsite_backup_files (
  bucket      text not null,
  name        text not null,
  updated_at  timestamptz,
  size        bigint,
  r2_key      text not null,
  copied_at   timestamptz not null default now(),
  primary key (bucket, name)
);
alter table offsite_backup_files enable row level security;

create table if not exists offsite_backup_runs (
  id           bigserial primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  kind         text not null check (kind in ('files', 'data')),
  ok           boolean,
  files_copied int,
  bytes_copied bigint,
  files_left   int,
  r2_prefix    text,
  detail       text
);
alter table offsite_backup_runs enable row level security;

create or replace function backup_list_files()
returns table (bucket text, name text, updated_at timestamptz, size bigint)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id, o.name, coalesce(o.updated_at, o.created_at),
         coalesce((o.metadata->>'size')::bigint, 0)
    from storage.objects o
   where o.name is not null
     and right(o.name, 25) <> '.emptyFolderPlaceholder'
   order by o.bucket_id, o.name;
$$;

create or replace function backup_table_names()
returns setof text
language sql stable security definer set search_path = '' as $$
  select t.table_name::text from information_schema.tables t
   where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
   order by 1;
$$;

create or replace function backup_table_json(p_table text)
returns json
language plpgsql stable security definer set search_path = '' as $$
declare r json;
begin
  if not exists (select 1 from information_schema.tables t
                  where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
                    and t.table_name = p_table) then
    raise exception 'not a data table: %', p_table;
  end if;
  execute format('select coalesce(json_agg(x), ''[]''::json) from public.%I x', p_table) into r;
  return r;
end $$;

create or replace function backup_schema_json()
returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'made_at', now(),
    'columns', (select json_agg(json_build_object(
        'table', c.table_name, 'column', c.column_name, 'type', c.data_type,
        'udt', c.udt_name, 'nullable', c.is_nullable, 'default', c.column_default,
        'position', c.ordinal_position) order by c.table_name, c.ordinal_position)
      from information_schema.columns c where c.table_schema = 'public'),
    'constraints', (select json_agg(json_build_object(
        'table', cl.relname, 'name', con.conname, 'definition', pg_get_constraintdef(con.oid))
        order by cl.relname, con.conname)
      from pg_constraint con join pg_class cl on cl.oid = con.conrelid
      join pg_namespace n on n.oid = cl.relnamespace where n.nspname = 'public'),
    'indexes', (select json_agg(json_build_object('table', i.tablename, 'definition', i.indexdef)
        order by i.tablename, i.indexname)
      from pg_indexes i where i.schemaname = 'public'),
    'policies', (select json_agg(json_build_object(
        'table', p.tablename, 'name', p.policyname, 'command', p.cmd, 'roles', p.roles,
        'using', p.qual, 'check', p.with_check) order by p.tablename, p.policyname)
      from pg_policies p where p.schemaname in ('public', 'storage')),
    'functions', (select json_agg(json_build_object('name', pr.proname,
        'definition', pg_get_functiondef(pr.oid)) order by pr.proname)
      from pg_proc pr join pg_namespace n on n.oid = pr.pronamespace
      where n.nspname = 'public' and pr.prokind = 'f'),
    'triggers', (select json_agg(json_build_object('table', cl.relname, 'name', tg.tgname,
        'definition', pg_get_triggerdef(tg.oid)) order by cl.relname, tg.tgname)
      from pg_trigger tg join pg_class cl on cl.oid = tg.tgrelid
      join pg_namespace n on n.oid = cl.relnamespace
      where n.nspname = 'public' and not tg.tgisinternal),
    'buckets', (select json_agg(json_build_object('id', b.id, 'public', b.public,
        'file_size_limit', b.file_size_limit, 'allowed_mime_types', b.allowed_mime_types))
      from storage.buckets b)
  );
$$;

revoke all on function backup_list_files()       from public, anon, authenticated;
revoke all on function backup_table_names()      from public, anon, authenticated;
revoke all on function backup_table_json(text)   from public, anon, authenticated;
revoke all on function backup_schema_json()      from public, anon, authenticated;
grant execute on function backup_list_files()     to service_role;
grant execute on function backup_table_names()    to service_role;
grant execute on function backup_table_json(text) to service_role;
grant execute on function backup_schema_json()    to service_role;
revoke all on offsite_backup_files from anon, authenticated;
revoke all on offsite_backup_runs  from anon, authenticated;
grant all on offsite_backup_files to service_role;
grant all on offsite_backup_runs  to service_role;
grant usage, select on sequence offsite_backup_runs_id_seq to service_role;
