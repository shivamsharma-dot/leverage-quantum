// src/lib/appsCache.js
// Client-side reader for the public.apps_feed Supabase cache.
//
// Written by : .github/workflows/apps-sync.yml, once a day (9am IST) -- it
//              just POSTs a GET to api/crm-leads.js's own apps_sync mode
//              (that endpoint owns the BigQuery query + the Supabase upsert
//              + the prune step; this file only ever reads what it wrote).
// Schema     : supabase/sql/apps_feed_setup.sql -- one row per application
//              (user_id_uuid, destination_country[_group/_original],
//              intake_category, intake_date, school_name, course_name,
//              first_app_submitted_at, first_app_month, first_app_date,
//              prospect_id, opportunity_id, source, vertical, country2,
//              futwork_human, futwork_ai, sub_source, opp_first_campaign_name),
//              plus row_key / sync_id / synced_at. first_app_submitted_at
//              (added with appv2, 2026-09-07) is a real 'YYYY-MM-DD' date --
//              the one to filter a date range on, rather than re-parsing
//              first_app_date's 'DD-Mon-YY' display string.
// Read by    : src/pages/AppsDashboard.jsx.
//
// No since/until on this table -- the underlying BigQuery query has none
// either (its own WHERE floor is fixed), and it's a full-snapshot cache
// wholesale-replaced by every sync run, not a date-bucketed additive one
// like overall_bq_daily/leverage_careers_daily. Same keyset-pagination rules
// as those two, carried over verbatim because both were real production
// bugs there first:
//   1. Supabase's hosted PostgREST caps every response at 1000 rows
//      regardless of 'limit', so a multi-row read pages with a keyset cursor.
//   2. Paging without an explicit ORDER BY is a second, independent bug --
//      every read here orders by row_key, the table's primary key.

import { sbProxyFetch } from './sbProxy'
import { friendlyReadError } from './httpErrors'
import { gunzipJson, rowsFromFile } from './snapshotRows'
const TABLE = 'apps_feed'
const SELECT = 'user_id_uuid,destination_country,destination_country_group,destination_country_original,intake_category,intake_date,school_name,course_name,first_app_submitted_at,first_app_month,first_app_date,prospect_id,opportunity_id,source,vertical,country2,futwork_human,futwork_ai,sub_source,opp_first_campaign_name'


// Both throws below include the response body, not just the status -- a
// PostgREST error for a column the migration hasn't added yet ('column
// apps_feed.first_app_submitted_at does not exist') only shows up in the
// body, and AppsDashboard.jsx's own error-message matching needs that exact
// text to tell "the table isn't set up at all" apart from "the table exists
// but is missing the newer appv2 columns" -- a bare '(400)' collapses both
// into the same unhelpful message.
async function sbGet(params, extraHeaders) {
  const r = await sbProxyFetch(TABLE, params, extraHeaders)
  if (!r.ok) throw new Error(friendlyReadError(TABLE, r.status, await r.text().catch(() => '')))
  const j = await r.json()
  if (!Array.isArray(j)) throw new Error(TABLE + ' returned a non-array response')
  return j
}

// 4,000 rows a request (about 2.9 MB) since reads now go through the server
// (sbProxy), which adds a fixed cost per request; the server caps at 5,000.
const PAGE = 4000

// One shard of the table: row_key in [lo, hi) and after the cursor. row_key is an
// md5 (hex), so splitting on its first character gives evenly sized shards.
async function sbGetPage(cursor, lo, hi, signal) {
  const p = new URLSearchParams({ select: SELECT + ',row_key', order: 'row_key.asc', limit: String(PAGE) })
  const conds = []
  if (cursor != null) conds.push('row_key.gt.' + cursor)
  else if (lo) conds.push('row_key.gte.' + lo)
  if (hi) conds.push('row_key.lt.' + hi)
  if (conds.length) p.set('and', '(' + conds.join(',') + ')')
  const r = await sbProxyFetch(TABLE, p, { signal })
  if (!r.ok) throw new Error(friendlyReadError(TABLE, r.status, await r.text().catch(() => '')))
  const rows = await r.json()
  if (!Array.isArray(rows)) throw new Error(TABLE + ' returned a non-array response')
  return rows
}

async function sbGetPageRetry(cursor, lo, hi, signal, attempts = 3, delay = 400) {
  let lastErr
  for (let i = 0; i < attempts; i++) {
    try { return await sbGetPage(cursor, lo, hi, signal) }
    catch (e) {
      if (e && e.name === 'AbortError') throw e
      lastErr = e; if (i < attempts - 1) await new Promise(res => setTimeout(res, delay * (i + 1)))
    }
  }
  throw lastErr
}

// Fetches the WHOLE cache -- there's no date range to narrow by, this is a
// full snapshot refreshed once a day. Returns rows shaped exactly like the
// real BigQuery query's own output (camelCase-free, same keys as the SQL's
// column aliases lower-cased) so AppsDashboard.jsx reads them directly.
// The table is read as 4 shards side by side (row_key starting 0-3, 4-7, 8-b,
// c-f) instead of one long chain of pages, so a first visit takes about a
// quarter of the time.
const SHARDS = [[null, '4'], ['4', '8'], ['8', 'c'], ['c', null]]

async function fetchShard(lo, hi, signal) {
  let all = []
  let cursor = null
  for (let guard = 0; guard < 2000; guard++) { // 20,00,000-row safety valve
    const rows = await sbGetPageRetry(cursor, lo, hi, signal)
    if (!rows.length) break
    all = all.concat(rows)
    if (rows.length < PAGE) break
    cursor = rows[rows.length - 1].row_key
  }
  return all
}

export async function fetchAppsCacheRows({ signal } = {}) {
  const parts = await Promise.all(SHARDS.map(([lo, hi]) => fetchShard(lo, hi, signal)))
  const all = [].concat(...parts)
  return all.map(r => { const { row_key, ...rest } = r; return rest })
}

// Newest synced_at stamp, so the page can show when the cache last ran
// rather than when this tab happened to fetch. Best-effort: a failure here
// must never block the actual data.
export async function fetchAppsCacheSyncedAt() {
  try {
    const p = new URLSearchParams({ select: 'synced_at', order: 'synced_at.desc', limit: '1' })
    const j = await sbGet(p)
    return j[0] && j[0].synced_at ? new Date(j[0].synced_at) : null
  } catch (_) { return null }
}

// A plain count of applications since a given 'YYYY-MM-DD' (first_app_submitted_at),
// e.g. for Overall's own MTD Scorecard Slack report (2026-09-10) -- that report only
// needs "how many applications this month," not the ~7,000+ full rows fetchAppsCacheRows
// pulls and pages through. One Prefer:count=exact request with limit=1 gets the total
// off the response's own Content-Range header without downloading a single row body.
//
// Real bug found live (2026-09-11): this had no upper bound at all, so the MTD
// Scorecard's Applications figure silently counted through TODAY -- breaking that
// report's own stated "complete days only" rule (Spend/Leads/QL all correctly stop
// at yesterday) -- confirmed by a live mismatch, e.g. 186 (no upper bound) vs. 180
// (through yesterday, matching the Overall dashboard's own figure). Optional
// untilIso closes that gap; omitted, this keeps its old no-upper-bound behavior for
// any other caller that genuinely wants "since X, no cap."
export async function fetchAppsCountSince(sinceIso, untilIso) {
  const params = { select: 'row_key', first_app_submitted_at: 'gte.' + sinceIso, limit: '1' }
  const p = new URLSearchParams(params)
  if (untilIso) p.append('first_app_submitted_at', 'lte.' + untilIso)
  const r = await sbProxyFetch(TABLE, p, { prefer: 'count=exact' })
  if (!r.ok) throw new Error(friendlyReadError(TABLE + ' count', r.status, await r.text().catch(() => '')))
  const range = r.headers.get('x-content-range') || ''
  const total = range.includes('/') ? parseInt(range.split('/')[1], 10) : NaN
  if (!Number.isFinite(total)) throw new Error(TABLE + ' count: unexpected content-range "' + range + '"')
  return total
}

// ---- Snapshot parts and the browser copy (2026-12-12) ----
// apps-sync.yml writes the table as 8 gzipped part files, served through
// /api/crm-leads?source=snapshot&kind=apps (see lib/snapshotServe.mjs).
export const APPS_PARTS = ['0', '1', '2', '3', '4', '5', '6', '7']
export const APPS_COLS = SELECT.split(',')

// Rows from a browser copy: { v: 2, parts: [gzipped snapshot files] }. Throws if corrupt.
export async function rowsFromCopy(copy) {
  const files = await Promise.all(copy.parts.map(gunzipJson))
  const out = []
  for (const f of files) out.push(...rowsFromFile(f))
  return out
}

// Rows read the slow way (no snapshot) packed into one gzipped snapshot-format file, so
// the browser copy always stores small compressed bytes rather than 60,000 objects.
export async function packRowsAsPart(rows) {
  const file = { v: 2, version: null, cols: APPS_COLS, rows: rows.map(r => APPS_COLS.map(c => (r[c] === undefined ? null : r[c]))) }
  const stream = new Blob([JSON.stringify(file)]).stream().pipeThrough(new CompressionStream('gzip'))
  return await new Response(stream).arrayBuffer()
}
