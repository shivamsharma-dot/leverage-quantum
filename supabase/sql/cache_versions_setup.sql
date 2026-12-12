-- 2026-12-12: change stamps for the snapshot files in Supabase Storage (bucket quantum-cache).
-- Every write to overall_bq_daily stamps each calendar month the changed rows belong to
-- ('overall_bq_daily:YYYY-MM'); every write to apps_feed stamps 'apps_feed'. The sync
-- workflows record the stamp each file was built at, and lib/snapshotServe.mjs only serves a
-- file while its stamp is still current, so a hand edit or delete can never be hidden by an
-- older file. Statement-level triggers: one stamp update per statement, not per row.

create table if not exists public.cache_versions (
  part_key text primary key,
  version timestamptz not null default clock_timestamp()
);
alter table public.cache_versions enable row level security;
revoke all on table public.cache_versions from anon, authenticated;

create or replace function public.cache_bump_overall_new() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into cache_versions(part_key, version)
  select k, clock_timestamp() from (
    select distinct 'overall_bq_daily:' || left(lead_date_iso::text, 7) as k
    from new_rows where lead_date_iso is not null
  ) s order by k
  on conflict (part_key) do update set version = excluded.version;
  return null;
end $$;

create or replace function public.cache_bump_overall_old() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into cache_versions(part_key, version)
  select k, clock_timestamp() from (
    select distinct 'overall_bq_daily:' || left(lead_date_iso::text, 7) as k
    from old_rows where lead_date_iso is not null
  ) s order by k
  on conflict (part_key) do update set version = excluded.version;
  return null;
end $$;

create or replace function public.cache_bump_overall_upd() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into cache_versions(part_key, version)
  select k, clock_timestamp() from (
    select 'overall_bq_daily:' || left(lead_date_iso::text, 7) as k from new_rows where lead_date_iso is not null
    union
    select 'overall_bq_daily:' || left(lead_date_iso::text, 7) from old_rows where lead_date_iso is not null
  ) s order by k
  on conflict (part_key) do update set version = excluded.version;
  return null;
end $$;

create or replace function public.cache_bump_overall_all() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update cache_versions set version = clock_timestamp() where part_key like 'overall_bq_daily:%';
  return null;
end $$;

create or replace function public.cache_bump_apps() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into cache_versions(part_key, version) values ('apps_feed', clock_timestamp())
  on conflict (part_key) do update set version = excluded.version;
  return null;
end $$;

revoke all on function public.cache_bump_overall_new(), public.cache_bump_overall_old(),
  public.cache_bump_overall_upd(), public.cache_bump_overall_all(), public.cache_bump_apps() from public, anon, authenticated;

drop trigger if exists cache_bump_ins on public.overall_bq_daily;
drop trigger if exists cache_bump_del on public.overall_bq_daily;
drop trigger if exists cache_bump_upd on public.overall_bq_daily;
drop trigger if exists cache_bump_trunc on public.overall_bq_daily;
create trigger cache_bump_ins after insert on public.overall_bq_daily
  referencing new table as new_rows for each statement execute function public.cache_bump_overall_new();
create trigger cache_bump_del after delete on public.overall_bq_daily
  referencing old table as old_rows for each statement execute function public.cache_bump_overall_old();
create trigger cache_bump_upd after update on public.overall_bq_daily
  referencing old table as old_rows new table as new_rows for each statement execute function public.cache_bump_overall_upd();
create trigger cache_bump_trunc after truncate on public.overall_bq_daily
  for each statement execute function public.cache_bump_overall_all();

drop trigger if exists cache_bump on public.apps_feed;
create trigger cache_bump after insert or update or delete or truncate on public.apps_feed
  for each statement execute function public.cache_bump_apps();

-- Starting stamps for what is already there.
insert into public.cache_versions(part_key, version)
select distinct 'overall_bq_daily:' || left(lead_date_iso::text, 7), clock_timestamp()
from public.overall_bq_daily where lead_date_iso is not null
on conflict (part_key) do nothing;
insert into public.cache_versions(part_key, version) values ('apps_feed', clock_timestamp())
on conflict (part_key) do nothing;
