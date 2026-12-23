-- Claire, phase 1 (2026-12-23): who may use her, a daily limit, and a log.
--
-- Claire is a read-only assistant inside StoneAnchor (supabase/functions/claire).
-- She answers questions using only what the asking login can already see —
-- the function uses that person's own sign-in, never the server's master key.
-- This script adds:
--
--   assistant_access   the logins allowed to use her (one row each), an on/off
--                      switch, and a daily question limit
--   assistant_usage    one row per question: when, tokens used, lookups made
--                      (no question or answer text is stored)
--   assistant_start()  called by the function before each question: says yes
--                      only for an allowed, switched-on, non-Executive login
--                      under its daily limit, and logs the question
--   assistant_finish() records how many tokens that question used
--
-- To turn Claire off for everyone instantly:
--   update assistant_access set enabled = false;
-- Safe to re-run. Apply to Test first, then live.

create table if not exists assistant_access (
  profile_id   uuid primary key references profiles(id) on delete cascade,
  enabled      boolean not null default true,
  daily_limit  int not null default 150 check (daily_limit between 0 and 2000),
  created_at   timestamptz not null default now()
);
alter table assistant_access enable row level security;

create table if not exists assistant_usage (
  id             bigserial primary key,
  profile_id     uuid not null references profiles(id) on delete cascade,
  asked_at       timestamptz not null default now(),
  model          text,
  input_tokens   int,
  output_tokens  int,
  lookups        int,
  ok             boolean
);
create index if not exists assistant_usage_profile_day on assistant_usage (profile_id, asked_at);
alter table assistant_usage enable row level security;

-- People may see their own access row (the site uses it to show the Claire
-- button) and their own usage. Nobody can change either from the site.
drop policy if exists "assistant_access: read own" on assistant_access;
create policy "assistant_access: read own" on assistant_access
  for select to authenticated using (profile_id = (select auth.uid()));
drop policy if exists "assistant_usage: read own" on assistant_usage;
create policy "assistant_usage: read own" on assistant_usage
  for select to authenticated using (profile_id = (select auth.uid()));
revoke insert, update, delete on assistant_access from anon, authenticated;
revoke insert, update, delete on assistant_usage from anon, authenticated;
revoke all on assistant_access from anon;
revoke all on assistant_usage from anon;

-- Returns the new usage row id, or raises a plain-language reason.
create or replace function assistant_start(p_model text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  acc public.assistant_access%rowtype;
  used int;
  new_id bigint;
begin
  if me is null then raise exception 'Not signed in.'; end if;
  if exists (select 1 from public.profiles p where p.id = me and p.is_executive) then
    raise exception 'Claire is turned off for the Executive login, because it can see every company.';
  end if;
  select * into acc from public.assistant_access a where a.profile_id = me;
  if not found then raise exception 'Claire isn''t turned on for this login.'; end if;
  if not acc.enabled then raise exception 'Claire is switched off right now.'; end if;
  select count(*) into used from public.assistant_usage u
   where u.profile_id = me and u.asked_at > now() - interval '24 hours';
  if used >= acc.daily_limit then
    raise exception 'That''s the daily limit of % questions. It resets over the next 24 hours.', acc.daily_limit;
  end if;
  insert into public.assistant_usage (profile_id, model) values (me, p_model) returning id into new_id;
  return new_id;
end $$;

create or replace function assistant_finish(p_id bigint, p_input int, p_output int, p_lookups int, p_ok boolean)
returns void
language sql security definer set search_path = '' as $$
  update public.assistant_usage
     set input_tokens = p_input, output_tokens = p_output, lookups = p_lookups, ok = p_ok
   where id = p_id and profile_id = auth.uid();
$$;

revoke all on function assistant_start(text) from public, anon;
revoke all on function assistant_finish(bigint, int, int, int, boolean) from public, anon;
grant execute on function assistant_start(text) to authenticated;
grant execute on function assistant_finish(bigint, int, int, int, boolean) to authenticated;
