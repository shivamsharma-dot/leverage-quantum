-- 2026-12-12: the "last synced" lookups (order by synced_at desc limit 1) had no index
-- and scanned the whole table, so they sometimes timed out. Applied in the SQL editor.
create index if not exists idx_overall_bq_daily_synced_at on public.overall_bq_daily (synced_at desc);
create index if not exists idx_apps_feed_synced_at on public.apps_feed (synced_at desc);
