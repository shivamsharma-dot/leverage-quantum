// CRM leads from published Google Sheet CSV, aggregated by exact ad name (opp_first_campaign_name).
// Optional ?since=YYYY-MM-DD&until=YYYY-MM-DD filters rows by lead_created_date so CRM matches the
// same window Meta is showing. Without params it aggregates all-time.
// Returns { byName: { <adName>: leads }, total, rows, distinct, since, until, ts }.
//
// humanQL/aiQL (FW_Human_QL_Count / FW_AI_QL_Count columns): these are PER-DAY counts, same shape
// as `leads` -- an earlier assumption that they were fixed ad-level constants (one value repeated
// on every row for that ad) turned out to be wrong for current sheet data: a spot-check of July
// data found 94 of 225 distinct ad names had more than one distinct (human,ai) value across their
// rows in the same month. So they're summed per ad name and filtered by since/until exactly like
// `leads`/byName, not read once from the first row seen.

// auth helpers loaded via dynamic import() inside handler (this file is bundled as
// CommonJS; a static import of the .mjs ESM file crashes with ERR_REQUIRE_ESM)

const DEFAULT_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1r-e6pBCN5ysfeD3Eq6sxgLmf97mdeTtloMPylqnx6Ew/gviz/tq?tqx=out:csv&sheet=FBleads';

async function getSheetUrl() {
  if (process.env.CRM_SHEET_URL) return process.env.CRM_SHEET_URL;
  try {
    const { supabaseAdmin } = await import('../lib/auth.mjs');
            const r = await supabaseAdmin('app_preferences?select=value&key=eq.sheet_url_fbleads&limit=1');
          if (r.ok) {
      const rows = await r.json();
      const v = rows[0] && rows[0].value;
      if (v && String(v).trim()) return String(v).trim();
    }
  } catch (_) {}
  return DEFAULT_SHEET_URL;
}
const MONTHS = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };

// Parse 'DD-Mon-YYYY' (e.g. 02-Jul-2026) -> 'YYYY-MM-DD'. Returns null if unparseable.
function toIso(d) {
  if (!d) return null;
  const m = String(d).trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase()];
  if (mon == null) return null;
  const dd = String(m[1]).padStart(2, '0');
  const mm = String(mon + 1).padStart(2, '0');
  return m[3] + '-' + mm + '-' + dd;
}

function splitCsvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else { q = false; } }
      else cur += ch;
    } else {
      if (ch === '"') q = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// ── LeadSquared (live API) ──────────────────────────────────────────────────
// Merged into this endpoint rather than a new /api file -- Vercel Hobby is at the
// 12-function cap. Reached via ?source=leadsquared&mode=leads|opportunities|opportunity_meta|activities|activity_types|create_opportunity.
//
// Credentials: LEADSQUARED_ACCESS_KEY / LEADSQUARED_SECRET_KEY, Vercel env only (never
// app_preferences -- that table is readable with the public anon key, see the Slack bot
// token note elsewhere in this repo for the same reasoning).
//
// Host: LeadSquared's API host is region-specific and different from the account's UI
// subdomain. The UI links elsewhere in this app point at in21.leadsquared.com, which per
// LeadSquared's own host table (https://apidocs.leadsquared.com/api-host/) maps to the
// India-Mumbai API host below. LEADSQUARED_API_HOST overrides this if it's wrong --
// LeadSquared's own 401 response names the correct host when you guess wrong, so a
// mismatch here is self-diagnosing, not a dead end.
const LEADSQUARED_DEFAULT_HOST = 'https://api-in21.leadsquared.com'

function leadsquaredCreds() {
  const accessKey = process.env.LEADSQUARED_ACCESS_KEY
  const secretKey = process.env.LEADSQUARED_SECRET_KEY
  const host = process.env.LEADSQUARED_API_HOST || LEADSQUARED_DEFAULT_HOST
  return { accessKey, secretKey, host }
}

async function leadsquaredRequest(method, path, { accessKey, secretKey, host }, body, extraQuery, retriesLeft) {
  const qs = new URLSearchParams({ accessKey, secretKey, ...(extraQuery || {}) })
  const url = host.replace(/\/$/, '') + path + '?' + qs.toString()
  const r = await fetch(url, method === 'GET' ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  if (!r.ok) {
    // LeadSquared's 401 on a wrong regional host names the right one in the body --
    // surface that verbatim instead of a generic "unauthorized" so it's actionable.
    const msg = (data && (data.ExceptionMessage || data.Message)) || (typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 300))
    // A real, observed LeadSquared rate limit ("API calls exceeded the limit of 72 in 5
    // second(s)") -- confirmed live 2026-09-13 while parallelizing the Distinct Queued
    // fetch: several KPI fetches on the same page load (main metrics, Distinct Queued,
    // Owner enrichment) can legitimately burst past it together, not just from a runaway
    // loop. Retried with backoff (matches this file's own established pattern for
    // LeadSquared/BigQuery rate-limit errors elsewhere) rather than surfaced immediately.
    // A plain LeadSquared 500 ("There was an error processing the request") is retried
    // the same way -- confirmed live 2026-09-22 on the Attempted-Not-Closed page (a
    // heavy chunked table fetch running concurrently with the Disposition Status bulk
    // warm-up, each firing large multi-hundred-condition search bodies) -- this reads as
    // the same class of transient backend overload as the 429 case, not a permanent
    // failure, so the same backoff-and-retry treatment applies before giving up.
    const left = retriesLeft == null ? 3 : retriesLeft
    if ((r.status === 429 || r.status === 500) && left > 0) {
      const wait = (4 - left) * 1500 + 1000
      await new Promise(res => setTimeout(res, wait))
      return leadsquaredRequest(method, path, { accessKey, secretKey, host }, body, extraQuery, left - 1)
    }
    throw new Error(`LeadSquared ${r.status}: ${msg}`)
  }
  return data
}
async function leadsquaredPost(path, creds, body, extraQuery) { return leadsquaredRequest('POST', path, creds, body, extraQuery) }
async function leadsquaredGet(path, creds, extraQuery) { return leadsquaredRequest('GET', path, creds, undefined, extraQuery) }

// LeadSquared's own per-request page-size ceiling -- confirmed live against this real
// account (requesting more is silently clamped, and page 2 of a "page 1" request reliably
// returns a full second 1000 with zero overlap), so this was NEVER the real reason every
// tab topped out at 1000 total. The real reason: every caller here used to fetch exactly
// ONE page and never asked for page 2+. fetchAllPages loops PageIndex 1,2,3... until a page
// comes back short (real end of data) or `maxPages` is hit -- bounded, not unlimited,
// because real volume on this account varies wildly by data type: Leads/Opportunities run a
// few thousand per typical window, but one single Activity Type alone was measured live at
// 15.8 MILLION total records account-wide, so looping "until done" for Activities would
// either time out this function or hammer LeadSquared's API for no useful reason -- nobody
// scrolls a 15M-row grid. Each caller below picks a cap sized to its own real volume.
const LSQ_PAGE_SIZE = 1000
// Fetches page 1 alone first (its length already tells us whether a page 2 could possibly
// exist), then -- if more might be needed -- fires pages 2..maxPages CONCURRENTLY rather
// than one at a time. Sequential looping here was a real, measured problem: a single day of
// one Activity Type took ~40s wall-clock (5 pages + up to 5 more chunked contact-name
// lookups, every one of them awaited one after another) -- close enough to the 60s function
// budget to risk timing out on a slightly wider window, and a genuinely bad "Loading..."
// wait either way. Each PageIndex is an independent, self-contained request (not a cursor
// that depends on the previous response), so requesting them in parallel is safe; the only
// correctness nuance is truncating the result at the first page (IN ORDER) that came back
// short, even if a later page in the same parallel batch happened to come back full -- that
// can only happen if data changed mid-fetch, and "trust the earliest signal of the true end"
// is the safer read.
async function fetchAllPages(fetchPage, maxPages) {
  const first = await fetchPage(1, LSQ_PAGE_SIZE)
  if (first.length < LSQ_PAGE_SIZE) return { rows: first, truncated: false } // real end of data on page 1 itself
  if (maxPages <= 1) return { rows: first, truncated: true } // page 1 was full and the cap is 1 -- more may exist, unknown
  const restIndexes = []
  for (let i = 2; i <= maxPages; i++) restIndexes.push(i)
  const rest = await Promise.all(restIndexes.map(i => fetchPage(i, LSQ_PAGE_SIZE)))
  let rows = first.slice()
  let truncated = true
  for (const page of rest) {
    rows = rows.concat(page)
    if (page.length < LSQ_PAGE_SIZE) { truncated = false; break }
  }
  return { rows, truncated }
}

// Same contract as fetchAllPages, but fires the "rest of the pages" in bounded
// concurrent BATCHES (chunkSize at a time) instead of all at once. Needed once a
// caller's maxPages gets large enough that firing every remaining page
// simultaneously risks tripping LeadSquared's own real per-account rate limit
// (confirmed live elsewhere in this file: "429: API calls exceeded the limit of 72
// in 5 second(s)" -- a related feature was removed after hitting exactly this).
// fetchAllPages itself is left untouched since most of its callers use a small
// enough maxPages that this was never a real risk for them.
async function fetchAllPagesChunked(fetchPage, maxPages, chunkSize) {
  const first = await fetchPage(1, LSQ_PAGE_SIZE)
  if (first.length < LSQ_PAGE_SIZE) return { rows: first, truncated: false }
  if (maxPages <= 1) return { rows: first, truncated: true }
  let rows = first.slice()
  let truncated = true
  let pageIndex = 2
  while (pageIndex <= maxPages) {
    const batchEnd = Math.min(pageIndex + chunkSize - 1, maxPages)
    const batchIndexes = []
    for (let i = pageIndex; i <= batchEnd; i++) batchIndexes.push(i)
    const batchResults = await Promise.all(batchIndexes.map(i => fetchPage(i, LSQ_PAGE_SIZE)))
    let hitRealEnd = false
    for (const page of batchResults) {
      rows = rows.concat(page)
      if (page.length < LSQ_PAGE_SIZE) { truncated = false; hitRealEnd = true; break }
    }
    if (hitRealEnd) break
    pageIndex = batchEnd + 1
  }
  return { rows, truncated }
}

// Last 7 complete days -- the default window for the by-event-code activity feed below.
function defaultRecentWindow() {
  const toIso = d => d.toISOString().slice(0, 10)
  const until = new Date()
  const since = new Date(until.getTime() - 7 * 86400000)
  return { since: toIso(since), until: toIso(until) }
}

// LeadSquared's own "Lead Capture" event (code 23) -- fires for every new lead regardless
// of source, so it's a safe, always-populated default Activity Type when the caller hasn't
// picked one yet (e.g. a bare connection test, or a fresh page load before the user has
// chosen a type from the activity_types dropdown).
const DEFAULT_ACTIVITY_EVENT_CODE = 23

// Leads.Get (advanced search by lead criteria) -- filters mirror what LeadSquared's own
// "Manage Leads" grid filters on: a field name (LookupName), an operator, and a value.
// since/until filter on CreatedOn, matching the date-range convention every other data
// source in this app already uses.
// 10 pages (10,000 rows) -- generous headroom over the old flat 1000 cap; live-tested
// against this account's default 30-day window, which already returned a full 2,000+
// (page 1 AND page 2 both came back completely full) with the OLD single-page code, so the
// old cap wasn't a rare edge case, it silently dropped real rows on an ordinary page load.
const LEADS_MAX_PAGES = 10
async function fetchLeadSquaredLeads(creds, { since, until }) {
  const fetchPage = (pageIndex, pageSize) => leadsquaredPost('/v2/LeadManagement.svc/Leads.Get', creds, {
    Parameter: since || until
      ? { LookupName: 'CreatedOn', LookupValue: (since || '1900-01-01') + ' 00:00:00', SqlOperator: '>=' }
      : { LookupName: 'CreatedOn', LookupValue: '1900-01-01 00:00:00', SqlOperator: '>=' },
    Columns: { Include_CSV: 'ProspectID,FirstName,LastName,EmailAddress,Phone,Mobile,LeadType,Source,Status,ProspectStage,Owner,CreatedOn,ModifiedOn' },
    Sorting: { ColumnName: 'CreatedOn', Direction: '1' },
    Paging: { PageIndex: pageIndex, PageSize: pageSize },
  }).then(data => Array.isArray(data) ? data : (data && data.Leads) || [])

  const { rows, truncated } = await fetchAllPages(fetchPage, LEADS_MAX_PAGES)
  // until isn't expressible as a second SqlOperator in one Parameter block (the API takes
  // one field/operator/value triple) -- filtered client-side on the returned rows instead.
  const filtered = until ? rows.filter(r => !r.CreatedOn || r.CreatedOn <= until + ' 23:59:59') : rows
  const ownerMap = await fetchLeadSquaredUsersMap(creds)
  filtered.forEach(r => { if (r.Owner) r.OwnerName = resolveOwnerName(ownerMap, r.Owner) })
  return { rows: filtered, count: filtered.length, truncated, since, until }
}

// UserManagement.svc/Users.Get -- one shared raw fetch (cached) behind both name
// resolution below and Sales Group resolution (fetchLeadSquaredUserGroupsMap, near
// fetchLiveQlOpportunityOwners) -- avoids a second identical Users.Get network call for
// the same underlying data.
let _lsqUsersRawCache = null
async function fetchLeadSquaredUsersRaw(creds) {
  if (_lsqUsersRawCache) return _lsqUsersRawCache
  const data = await leadsquaredGet('/v2/UserManagement.svc/Users.Get', creds)
  _lsqUsersRawCache = Array.isArray(data) ? data : []
  return _lsqUsersRawCache
}

// Resolves a GUID like Owner/CreatedBy into a real display name. LeadSquared's own UI
// shows real names in these columns (verified live: "Futwork AI", "JULIUS ALICE
// MAUYON"), not raw GUIDs, so this is needed for parity, not a nice-to-have. Cached in
// memory per cold start -- same pattern as the opportunity-metadata cache below, since
// the user list is effectively static within a session.
let _lsqUsersCache = null
async function fetchLeadSquaredUsersMap(creds) {
  if (_lsqUsersCache) return _lsqUsersCache
  const rows = await fetchLeadSquaredUsersRaw(creds)
  const byId = {}
  rows.forEach(u => { byId[u.ID] = [u.FirstName, u.LastName].filter(Boolean).join(' ').trim() || u.EmailAddress || u.ID })
  _lsqUsersCache = byId
  return byId
}

// 39e9f9ab-f347-11ea-9e36-0a2bd9889d72 -- LeadSquared's own reserved, platform-internal
// placeholder owner (confirmed live: it's what a brand-new, not-yet-distributed lead's
// OwnerId resolves to; LeadSquared's UI itself renders it as "System Test"). It genuinely
// has no row in Users.Get/User/AdvancedSearch/User/Retrieve-ByUserId under ANY lookup --
// verified via all three -- so ownerMap[owner] always misses it and every Owner/OwnerName
// column on this page was showing the raw 36-char GUID instead of a real name. Resolved
// here to the same label LeadSquared itself uses, and any OTHER genuinely-unresolvable
// owner id (should be rare -- a real edge case, not the common path) is truncated rather
// than dumped as a full raw GUID.
const LEADSQUARED_UNASSIGNED_OWNER_ID = '39e9f9ab-f347-11ea-9e36-0a2bd9889d72'
function resolveOwnerName(ownerMap, ownerId) {
  if (ownerMap[ownerId]) return ownerMap[ownerId]
  if (ownerId === LEADSQUARED_UNASSIGNED_OWNER_ID) return 'System Test (unassigned)'
  return typeof ownerId === 'string' && ownerId.length > 12 ? ownerId.slice(0, 8) + '…' : ownerId
}

// Opportunity/Retrieve/BySearchParameter -- OpportunityEventCode is account-specific;
// 12003 is the code this same LeadSquared account already uses elsewhere in this app
// (see LEADSQUARED_OPPORTUNITY_EVENT in HumanQLDetailDashboard.jsx) for opportunity deep
// links, so it's reused here as the default rather than guessed fresh.
// 10 pages (10,000 rows) -- same reasoning/cap as Leads above (live-tested: 12 pages/12,000
// rows all came back completely full on this account's real Opportunity data before this
// was bounded, so the true total comfortably exceeds this cap too, but 10,000 covers any
// realistic date-window view with room to spare).
const OPPORTUNITIES_MAX_PAGES = 10
async function fetchLeadSquaredOpportunities(creds, { since, until, eventCode, status }) {
  const code = Number(eventCode) || 12003
  // First real error hit against the live account: "AdvancedSearch criteria does not match
  // ActivityEvent passed" -- this search REQUIRES the AdvancedSearch to restate the same
  // OpportunityEventCode as its own condition (LSO:"ActivityEvent"/LSO_Type:"PAEvent"), it
  // is not implied by OpportunityEventCode alone. This condition is now always present and
  // is the ONLY RowCondition sent -- it's the one shape actually confirmed to work.
  //
  // A CreatedOn "between" RowCondition was tried here next and turned out to be a wrong
  // guess -- it 400'd with "request body contains malformed or unexpected JSON" on every
  // real attempt. Root-caused by intercepting LeadSquared's OWN frontend request (its
  // internal ActivityGrid endpoint) while changing the date filter in the real UI: date
  // range there is sent as separate top-level DateRangeFrom/DateRangeTo fields, NOT as an
  // AdvancedSearch RowCondition at all -- so there was never a matching RowCondition shape
  // to find, on this endpoint, for a plain date field. Status was never verified as a
  // RowCondition either (only ActivityEvent has a confirmed-working example) so it's not
  // risked here. Both since/until and status are filtered on the returned page client-side
  // instead -- safe because Sorting below is newest-first, so the top `pageSize` rows are
  // exactly the most recent ones a date-window filter would want anyway.
  const rowCondition = [{ SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) }]
  const advancedSearch = {
    GrpConOp: 'And',
    Conditions: [{ Type: 'Activity', ConOp: 'and', RowCondition: rowCondition }],
    QueryTimeZone: 'India Standard Time',
  }
  // Cross-checked live against LeadSquared's own internal grid (its ActivityGrid endpoint,
  // intercepted directly): with every filter genuinely cleared (Owner/Status/Stage all
  // "any", date range "All Time"), the real "University Admission Opportunity" total is
  // 4,870,025 -- not the few thousand this assumed. RecordCount here is the SAME real number
  // this endpoint's own docs promise, so it's captured once and surfaced honestly instead of
  // silently implying our bounded page-fetch (below) is anywhere close to complete.
  let totalCount = null
  const fetchPage = (pageIndex, pageSize) => leadsquaredPost('/v2/OpportunityManagement.svc/Retrieve/BySearchParameter', creds, {
    OpportunityEventCode: code,
    AdvancedSearch: JSON.stringify(advancedSearch),
    Paging: { PageIndex: pageIndex, PageSize: pageSize },
    Sorting: { ColumnName: 'CreatedOn', Direction: 1 },
  }).then(data => {
    // Response shape is {"RecordCount":N,"List":[...]} per apidocs.leadsquared.com's own
    // documented example -- the original code checked data.Opportunities/data.RecordSet,
    // neither of which the docs ever showed; that silently returned [] even when the API
    // had real matching rows under "List", which is why every prior test here only ever
    // proved "no error", never "real data comes back". Confirmed live after fixing.
    if (totalCount == null && data && typeof data.RecordCount === 'number') totalCount = data.RecordCount
    return Array.isArray(data) ? data : (data && (data.List || data.Opportunities || data.RecordSet)) || []
  })
  const { rows: fetchedRows, truncated } = await fetchAllPages(fetchPage, OPPORTUNITIES_MAX_PAGES)
  let rows = fetchedRows
  if (since) rows = rows.filter(r => !r.CreatedOn || r.CreatedOn >= since + ' 00:00:00')
  if (until) rows = rows.filter(r => !r.CreatedOn || r.CreatedOn <= until + ' 23:59:59')
  if (status) rows = rows.filter(r => r.Status === status)
  const [ownerMap, contactNames, typeMeta] = await Promise.all([
    fetchLeadSquaredUsersMap(creds),
    fetchLeadSquaredContactNames(creds, rows.map(r => r.RelatedProspectId)),
    fetchLeadSquaredOpportunityMeta(creds, { eventCode: code }).catch(() => null),
  ])

  // Same "resolve real field labels, never a raw mx_Custom_N key" treatment already proven
  // out on Activities below -- GetOpportunityTypeMetadata's Fields array (confirmed live:
  // 105 fields configured on this account's opportunity type, e.g. mx_Custom_81 => "Last
  // Disposition from Superbot", mx_Custom_100 => "Last Disposition from Futwork" -- two
  // genuinely distinct real fields the old hardcoded switch below silently merged into one
  // fake "Last Disposition" via `||`) is the only real source of truth for what "all the
  // columns" means here. Deliberately does NOT special-case mx_Custom_1 ("Opportunity
  // Name")/mx_Custom_2 ("Stage")/etc. as separate "base" columns the way the old hardcoded
  // list did -- they're just ordinary configured custom fields in LeadSquared's own data
  // model, so they flow through this same dynamic list (already sorted near the top by
  // their own real Sequence) exactly like the real product treats them.
  const fieldOrder = []
  const fieldLabels = {}
  if (typeMeta && Array.isArray(typeMeta.Fields)) {
    typeMeta.Fields
      .filter(f => f.SchemaName && f.SchemaName.startsWith('mx_Custom_'))
      .sort((a, b) => (a.Sequence || 0) - (b.Sequence || 0))
      .forEach(f => { fieldLabels[f.SchemaName] = f.DisplayName || f.SchemaName; fieldOrder.push(f.DisplayName || f.SchemaName) })
  }
  rows.forEach(r => {
    if (r.Owner) r.OwnerName = resolveOwnerName(ownerMap, r.Owner)
    r.ContactName = contactNames[r.RelatedProspectId] || null
    const fields = {}
    Object.keys(r).forEach(k => {
      if (k.startsWith('mx_Custom_') && r[k] != null && r[k] !== '') fields[fieldLabels[k] || k] = r[k]
    })
    r.Fields = fields
  })
  // If the metadata call failed (or a key it never described shows up anyway), fall back to
  // the union of whatever custom-field keys were actually observed in the real data -- a
  // metadata hiccup should never silently hide a column real data clearly has.
  if (!fieldOrder.length) {
    const seen = new Set()
    rows.forEach(r => Object.keys(r.Fields || {}).forEach(k => seen.add(k)))
    fieldOrder.push(...seen)
  }

  // allTimeTotal is NOT scoped to the requested date window -- this endpoint's date filter
  // only ever runs client-side on whatever page(s) get fetched (see the long comment on
  // rowCondition above for why), so RecordCount here reflects every Opportunity of this
  // type ever created, account-wide. Deliberately kept separate from `truncated` (which IS
  // about this window) rather than combined into one misleading "X of Y" -- comparing a
  // few thousand windowed rows against a multi-million all-time count would make the
  // truncation banner fire on every single load regardless of whether the window itself was
  // fully captured.
  return { rows, count: rows.length, truncated, allTimeTotal: totalCount, since, until, fieldColumns: fieldOrder }
}

// ProspectActivity.svc/Retrieve -- single-lead activity timeline (leadId given), OR the
// bulk cross-lead "Manage Activity" feed (no leadId), always scoped to one Activity Type
// via CustomActivity/RetrieveByActivityEvent.
//
// RetrieveRecentlyModified (the "all activity types combined" feed) was tried first and
// DROPPED -- verified live against this real account that it fails with LeadSquared's own
// generic "There was an error processing the request. Please contact administrator." on
// EVERY window tested, including a single day, not just wide ones. CustomActivity/
// RetrieveByActivityEvent (one Activity Type + date window) works reliably and even
// handles a 7-day window fine, returning real data (verified: 78,350 rows for eventCode 23
// "Lead Capture" over 7 days) -- so this account can browse activity, just not "all types
// at once"; the caller must pick a type (via the activity_types mode) exactly like
// LeadSquared's own Manage Activity screen already requires you to filter by Activity Type.
// Also returns CreatedByName/CreatedByEmailAddress (the real actor), which the dropped
// all-types feed never carried anyway.
// CustomActivity/GetActivitySetting -- real field schema (SchemaName -> DisplayName) for
// ONE Activity Type, same idea as GetOpportunityTypeMetadata but for activities. Without
// this, custom fields only come back as raw mx_Custom_N keys, which is meaningless in a
// UI -- LeadSquared's own Manage Activities screen shows real column names ("Country
// Interested", "Disposition", "Preferred Course", ...) resolved from exactly this endpoint.
// Cached per activity type per cold start (same reasoning as the opportunity-meta cache:
// this schema is effectively static, it only changes if someone edits the activity type
// in LeadSquared's own Settings).
const _lsqActivityMetaCache = {}
async function fetchLeadSquaredActivityTypeMeta(creds, eventCode, bypassCache) {
  const code = String(eventCode)
  if (!bypassCache && _lsqActivityMetaCache[code]) return _lsqActivityMetaCache[code]
  const data = await leadsquaredGet('/v2/ProspectActivity.svc/CustomActivity/GetActivitySetting', creds, { code })
  _lsqActivityMetaCache[code] = data
  return data
}

// Same schema GetActivitySetting already returns (see fetchLeadSquaredActivityTypeMeta
// above), reshaped for the Field Schema page: DisplayName/SchemaName/DataType/IsMandatory
// per field, in Sequence order -- the exact table LeadSquared's own Settings >
// Custom Notable Activity Type screen shows. `refresh` bypasses the per-cold-start
// cache, for right after someone edits a field in LeadSquared and wants to see it
// reflected immediately rather than waiting for this container to recycle.
// LeadSquared's real GetActivitySetting response (confirmed live, not just from
// docs) carries NO per-field CreatedOn/ModifiedOn/CreatedBy/ModifiedBy at all --
// the field object's full key list is SchemaName/InternalName/DisplayName/Value/
// DataType/IsMandatory/ShowInForm/Sequence/ParentField/OptionSet/
// DependentOptionSet/IsDefault/IsReadOnly/RenderType/ExportAsPlainText/
// IsMultiSelectDropdown/IncludeOthersOption/BehaviorOnMissingDropdownOption/
// IsOthersValue/InternalSchemaName/MaxFieldLength/StringRenderType/
// IsViewRestrictedField/IsSortable/IsEncrypted/DisplayValue/IsMasked -- none of
// which is a timestamp or an author. LeadSquared's own "Get Activity Change
// History" API (RetrieveActivityChange) tracks value edits on individual
// ACTIVITY RECORDS, not schema/field definitions; its Admin Audit Logs cover only
// SLA Policies/Assignment Rules; its Lead Field Audit is Lead-entity-only with no
// API. None of the four exposes who added/changed an activity-type field, or
// when -- confirmed, not assumed. A Quantum-side "first seen" tracker was tried
// and deliberately removed: the ask was for LeadSquared's own record, not
// Quantum's guess at one, so this page has no Created/Modified columns at all.
async function fetchLeadSquaredActivitySchema(creds, { code, refresh }) {
  if (!code) throw new Error('code is required')
  const data = await fetchLeadSquaredActivityTypeMeta(creds, code, !!refresh)
  // dataType is passed through verbatim (whatever string LeadSquared's own API
  // returns, e.g. "String"/"SearchableDropdown"/"ActiveUsers") rather than
  // guessed/relabeled here -- confirmed live in Settings > Custom Notable
  // Activity Type that only Dropdown-family fields have any options concept at
  // all (a String field's own edit screen has no options UI), so the frontend
  // only offers "View options" for those.
  const fields = Array.isArray(data && data.Fields) ? data.Fields
    .slice()
    .sort((a, b) => (a.Sequence || 0) - (b.Sequence || 0))
    .map(f => ({
      schemaName: f.SchemaName, displayName: f.DisplayName || f.SchemaName,
      dataType: f.DataType || '', isMandatory: !!f.IsMandatory,
    })) : []
  return { code: String(code), displayName: (data && data.DisplayName) || '', score: (data && data.Score) || 0, fields }
}

// ActivityField/Dropdown/Options/Get -- the authoritative list of values LeadSquared
// will actually accept for one Dropdown-type custom field, straight from Settings >
// Custom Notable Activity Type's own picklist config (not guessed from past postback
// data). This is what the Futwork Errors page's "invalid dropdown option" failures are
// being rejected against -- surfacing it lets someone see, side by side, what Futwork
// sent vs. what LeadSquared will actually accept for that exact field.
async function fetchLeadSquaredDropdownOptions(creds, { code, schemaName }) {
  if (!code || !schemaName) throw new Error('code and schemaName are required')
  const data = await leadsquaredPost('/v2/ProspectActivity.svc/ActivityField/Dropdown/Options/Get', creds,
    { Parameter: { SchemaName: schemaName, ActivityEventCode: Number(code) } }, {})
  return { options: (data && data.Options) || [] }
}

// Leads/Retrieve/ByIds -- resolves RelatedProspectId GUIDs into real contact names. Same
// reasoning as the Owner-name resolution: LeadSquared's own Manage Activities screen shows
// a real "Contacts Name" column, not a bare GUID, and the activity response itself only
// ever carries the GUID.
async function fetchLeadSquaredContactNames(creds, ids) {
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (!unique.length) return {}
  // PageSize here caps the RESULT rows at 1000, same real ceiling as everywhere else in
  // this file -- with the row caps above now allowing up to 10,000 leads/opportunities or
  // 5,000 activities in one load, the number of DISTINCT contacts among them can easily
  // exceed 1000 too. Chunking the INPUT id list into groups of <=1000 guarantees each
  // chunk's own result set is small enough to fit in one un-paginated response.
  const chunks = []
  for (let i = 0; i < unique.length; i += 1000) chunks.push(unique.slice(i, i + 1000))
  // Chunks are independent lookups (no shared cursor/state) -- fired concurrently rather
  // than one at a time, same reasoning as fetchAllPages above.
  const results = await Promise.all(chunks.map(chunk => leadsquaredPost('/v2/LeadManagement.svc/Leads/Retrieve/ByIds', creds, {
    SearchParameters: { LeadIds: chunk },
    Columns: { Include_CSV: 'ProspectID,FirstName,LastName' },
    Paging: { PageIndex: 1, PageSize: 1000 },
  })))
  const map = {}
  results.forEach(data => {
    const rows = (data && data.Leads) || []
    rows.forEach(r => { if (r.ProspectID) map[r.ProspectID] = [r.FirstName, r.LastName].filter(Boolean).join(' ').trim() || null })
  })
  return map
}

// A minority of activity types carry a plain string in ActivityEvent_Note (verified live:
// "Call queued successfully at Futwork" for "Manual Lead Qualification - Futwork") rather
// than the {keyvalueinfo}{...} blob "Lead Capture" uses. Both are folded into the same
// Fields dict below so the frontend never has to know which shape a given type uses.
function parseKeyValueNote(note) {
  if (!note || typeof note !== 'string' || !note.startsWith('{keyvalueinfo}')) return {}
  const body = note.replace(/^\{keyvalueinfo\}/, '')
  const out = {}
  body.split('{next}').forEach(pair => {
    const idx = pair.indexOf('{=}')
    if (idx === -1) return
    const k = pair.slice(0, idx).replace(/^\{/, '').trim()
    const v = pair.slice(idx + 3).replace(/\}+$/, '').trim()
    if (k) out[k] = v
  })
  return out
}

// Only 5 pages (5,000 rows) here, well below the Leads/Opportunities cap -- confirmed live
// that ONE Activity Type on this account alone totals 15.8 MILLION records account-wide
// (via the real RecordCount this same endpoint returns), so "loop until done" is never the
// right move here. Real LeadSquared's own Manage Activities screen doesn't bulk-load
// millions of rows into one grid either -- it paginates and expects you to narrow the
// Activity Type/date window, which is why `totalCount` below (LeadSquared's own RecordCount
// for the full window, independent of how many rows were actually fetched) is surfaced
// honestly to the frontend rather than silently presenting 1,000 or 5,000 as if it were
// everything.
const ACTIVITIES_MAX_PAGES = 5
async function fetchLeadSquaredActivities(creds, { leadId, since, until, eventCode, pageIndex, pageSize }) {
  if (leadId) {
    const body = { Parameter: {}, Paging: { Offset: '0', RowCount: String(Math.min(pageSize || 50, 1000)) } }
    const data = await leadsquaredPost('/v2/ProspectActivity.svc/Retrieve', creds, body, { leadId })
    const rows = (data && data.ProspectActivities) || []
    return { rows, count: (data && data.RecordCount) || rows.length, leadId }
  }
  const win = (!since && !until) ? defaultRecentWindow() : { since, until }
  const fromDate = (win.since || defaultRecentWindow().since) + ' 00:00:00'
  const toDate = (win.until || defaultRecentWindow().until) + ' 23:59:59'
  const code = Number(eventCode) || DEFAULT_ACTIVITY_EVENT_CODE

  let totalCount = null
  const fetchPage = (pi, ps) => leadsquaredPost('/v2/ProspectActivity.svc/CustomActivity/RetrieveByActivityEvent', creds, {
    Parameter: { FromDate: fromDate, ToDate: toDate, ActivityEvent: code, RemoveEmptyValue: true },
    Paging: { PageIndex: pi, PageSize: ps },
    Sorting: { ColumnName: 'CreatedOn', Direction: 1 },
  }).then(data => {
    // RecordCount is the real total matching this Activity Type + date window, independent
    // of PageSize -- captured once (it's the same value on every page) so the frontend can
    // show "X of Y" honestly instead of presenting whatever we fetched as if it were all of it.
    if (totalCount == null && data && typeof data.RecordCount === 'number') totalCount = data.RecordCount
    return (data && data.List) || []
  })
  const { rows, truncated: pageCapped } = await fetchAllPages(fetchPage, ACTIVITIES_MAX_PAGES)
  const truncated = pageCapped || (totalCount != null && totalCount > rows.length)

  // Resolve everything LeadSquared's own Manage Activities screen would show, so the
  // frontend never has to render a raw GUID or a raw mx_Custom_N key.
  const [typeMeta, contactNames] = await Promise.all([
    fetchLeadSquaredActivityTypeMeta(creds, code).catch(() => null),
    fetchLeadSquaredContactNames(creds, rows.map(r => r.RelatedProspectId)),
  ])
  const fieldOrder = []
  const fieldLabels = {}
  if (typeMeta && Array.isArray(typeMeta.Fields)) {
    typeMeta.Fields
      .filter(f => f.SchemaName && f.SchemaName.startsWith('mx_Custom_'))
      .sort((a, b) => (a.Sequence || 0) - (b.Sequence || 0))
      .forEach(f => { fieldLabels[f.SchemaName] = f.DisplayName || f.SchemaName; fieldOrder.push(f.DisplayName || f.SchemaName) })
  }
  rows.forEach(r => {
    r.ContactName = contactNames[r.RelatedProspectId] || null
    const fields = { ...parseKeyValueNote(r.ActivityEvent_Note) }
    if (r.ActivityEvent_Note && !r.ActivityEvent_Note.startsWith('{keyvalueinfo}')) fields['Note'] = r.ActivityEvent_Note
    Object.keys(r).forEach(k => {
      if (k.startsWith('mx_Custom_') && r[k] != null && r[k] !== '') {
        fields[fieldLabels[k] || k] = r[k]
      }
    })
    r.Fields = fields
  })
  // If the metadata call failed, fall back to the union of custom-field keys actually
  // observed in the real data (including the ad-hoc 'Note' key plain-string types use) --
  // a metadata hiccup should never silently hide a column real data clearly has.
  if (!fieldOrder.length) {
    const seen = new Set()
    rows.forEach(r => Object.keys(r.Fields || {}).forEach(k => seen.add(k)))
    fieldOrder.push(...seen)
  }
  return {
    rows, count: rows.length, totalCount, truncated, since: win.since, until: win.until, eventCode: code,
    fieldColumns: fieldOrder,
  }
}

// Live QLs -- a genuinely fast, correct "how many QLs today" for Manual Lead Qualification
// (234) and Futwork AI Call Qualification (253), discovered 2026-09-06 by capturing
// LeadSquared's own "Manage Activities" UI network call, NOT from documented behavior.
//
// Why this exists as a SEPARATE code path from fetchLeadSquaredActivities above:
// CustomActivity/RetrieveByActivityEvent's FromDate/ToDate params (used above) do NOT
// filter by date at all on this account -- confirmed live: a "today" request returned rows
// going back to Oct 2024, sorted newest-first, silently ignoring the window. The only
// reliable fix for THAT endpoint is paginating client-side until the date boundary is
// crossed (1-2 minutes for a busy day). This endpoint -- Activity/Retrieve/BySearchParameter,
// the "Activity Advanced Search" API -- is different and, used correctly, returns an exact
// RecordCount instantly with no pagination.
//
// Two non-obvious things make it work, neither in LeadSquared's public docs:
//  1. The CreatedOn condition's RSO must be one of LeadSquared's own preset keywords --
//     "opt-today" / "opt-yesterday" / "opt-this-week" / "opt-last-month" / etc -- NOT a
//     literal date or date range. A real "between 00:00:00 and 23:59:59" RSO is silently
//     ignored (RecordCount stays at the unfiltered all-time total). Confirmed live for both
//     "opt-today" (0, matching a real empty day) and "opt-yesterday" (10,729, exactly
//     matching the slow paginated count for the same day).
//  2. The AdvancedSearch JSON string must be byte-for-byte COMPACT -- no space after `:` or
//     `,`. This backend does a naive string-level consistency check, not real JSON parsing;
//     JSON.stringify(x, null, 2)-style spacing (or Python's default json.dumps) makes it
//     reject with "AdvancedSearch criteria does not match ActivityEvent passed" -- a
//     misleading error that has nothing to do with the real cause. Node's JSON.stringify
//     with no indentation argument is already compact by default, which is why the object
//     form below needs no special serializer (unlike the Python prototype this was
//     developed against, which needed an explicit separators=(',',':') override).
//
// The qualifying-disposition rule itself (Note=Post, Status=Final, Disposition in a
// specific 9-value list) was the FIRST thing tried and does not match LeadSquared's own UI
// count -- verified live it gives 355 against a real UI count of 202 for the same day. The
// UI's own real filter (captured from its ActivityGrid network call) checks ONLY
// CreatedOn=today AND (Disposition is an exact value OR contains one of 4 substrings) --
// no Note/Status condition at all. Empirically, on real data, every record matching those
// disposition patterns already has Note=Post and Status=Final anyway, so the two rules
// agree in practice -- but the UI's own rule is what's implemented here, since that's the
// one confirmed to match LeadSquared's own reporting exactly (187/152 for Human/AI on a
// real day, both exact matches).
const LIVE_QL_DATE_KEYWORDS = {
  today: 'opt-today', yesterday: 'opt-yesterday', this_week: 'opt-this-week',
  last_week: 'opt-last-week', this_month: 'opt-this-month', last_month: 'opt-last-month',
  last_seven_days: 'opt-last-seven-days', last_thirty_days: 'opt-last-thirty-days',
}
// "lik" is LeadSquared's own operator name for a substring/contains match (confirmed from
// the captured payload) -- not "contains" or "like".
// 'intent' also covers Low Intent Lead; 'ivy' and 'pathway' added 2026-10-31 (Interested in IVY / Pathways).
const LIVE_QL_CONTAINS_WORDS = ['spoken', 'transferred', 'future', 'intent', 'ivy', 'pathway']

// Field maps confirmed live via GetActivitySetting for each activity type -- custom field
// NUMBERING is per-activity-type in LeadSquared, so Human and AI use entirely different
// mx_Custom_N for the same concept (e.g. Budget is mx_Custom_34 on Human, mx_Custom_18 on
// AI). Restricted to fields meaningful as a filter/breakdown dimension for University
// Admission QLs -- excludes IDs, free-text notes, recording URLs, and other-vertical
// fields (Homes_*/Loan_*/Careers_* on Human's schema, which belong to different products).
const LIVE_QL_CHANNELS = {
  human: {
    code: 234,
    dispositionField: 'mx_Custom_4',
    dispositionExact: 'Interested in Call Back',
    queuedNote: 'Call queued successfully at Futwork',
    postNote: 'Post call response from Futwork',
    fields: {
      country: 'mx_Custom_1', preferredDegree: 'mx_Custom_2', intake: 'mx_Custom_3',
      disposition: 'mx_Custom_4', callDuration: 'mx_Custom_9', dispositionReason: 'mx_Custom_11',
      opportunityType: 'mx_Custom_14', opportunityCateredBy: 'mx_Custom_30',
      budget: 'mx_Custom_34', highestQualification: 'mx_Custom_35',
      firstCampaignName: 'mx_Custom_37', validPassport: 'mx_Custom_51',
      currentDegreeStatus: 'mx_Custom_53', firstChannelSource: 'mx_Custom_63',
      programPreference: 'mx_Custom_64',
      // "Futwork Project" (mx_Custom_36) per GetActivitySetting -- confirmed live
      // 2026-09-12, was never mapped before despite being a real, populated field.
      futworkProject: 'mx_Custom_36',
      // "Relevant Opportunity ID" per GetActivitySetting -- distinct from
      // RelatedProspectId (the Contact), this points at the University Admission
      // Opportunity this QL call is for.
      opportunityId: 'mx_Custom_55',
    },
  },
  ai: {
    code: 253,
    dispositionField: 'mx_Custom_9',
    dispositionExact: 'Interested in Callback',
    queuedNote: 'Call queued successfully at Futwork AI',
    postNote: 'Post call response from Futwork AI',
    fields: {
      firstCampaignName: 'mx_Custom_1', firstChannelSource: 'mx_Custom_2',
      firstContactChannel: 'mx_Custom_3', callStatus: 'mx_Custom_5', callDuration: 'mx_Custom_6',
      disposition: 'mx_Custom_9', opportunityType: 'mx_Custom_12', country: 'mx_Custom_13',
      validPassport: 'mx_Custom_14', intake: 'mx_Custom_15', currentCity: 'mx_Custom_16',
      preferredMode: 'mx_Custom_17', budget: 'mx_Custom_18', highestQualification: 'mx_Custom_21',
      preferredDegree: 'mx_Custom_22', preferredCourse: 'mx_Custom_23',
      futworkProject: 'mx_Custom_24', dispositionReason: 'mx_Custom_26',
      currentDegreeStatus: 'mx_Custom_28',
      // A GENUINELY SEPARATE field from futworkProject (mx_Custom_24, "Futwork
      // Project/Campaign") above -- confirmed live 2026-09-12 via GetActivitySetting.
      // Was never mapped before.
      futworkAiProject: 'mx_Custom_32',
      // "Opportunity ID" per GetActivitySetting -- same University Admission
      // Opportunity concept as Human's mx_Custom_55 above, different field number.
      opportunityId: 'mx_Custom_7',
    },
  },
}

// extraAnd: optional array of {LSO, LSO_Type, Operator, RSO} appended into the SAME
// AND'd RowCondition list that already carries ActivityEvent+CreatedOn -- used for a
// single-value server-side narrow (not currently wired to the frontend; multi-select
// advanced-filter chips are applied client-side instead, see fetchLiveQlChannel below,
// since QL row counts are always small enough -- low hundreds -- for one unfiltered
// fetch, and client-side filtering avoids re-deriving LeadSquared's own AND/OR precedence
// rules for an arbitrary combination of multi-value chips).
function buildQlAdvancedSearch(code, dispositionField, dateKeyword, exactVal, extraAnd) {
  const dateBlockConditions = [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
    { SubConOp: 'And', LSO: 'CreatedOn', LSO_Type: 'DateTime', Operator: 'eq', RSO: dateKeyword },
  ]
  ;(extraAnd || []).forEach(c => dateBlockConditions.push({ SubConOp: 'And', ...c }))
  const conds = [{ Type: 'Activity', ConOp: 'and', RowCondition: dateBlockConditions, IsFilterCondition: true }]
  if (exactVal) {
    conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
      { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
      { SubConOp: 'And', LSO_Type: 'String', LSO: dispositionField, Operator: 'eq', RSO: exactVal, RSO_IsMailMerged: false },
      { SubConOp: 'And', LSO_Type: 'DateTime', LSO: 'ActivityTime', Operator: 'eq', RSO: 'opt-all-time' },
    ] })
  }
  LIVE_QL_CONTAINS_WORDS.forEach(w => {
    conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
      { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
      { SubConOp: 'And', LSO_Type: 'String', LSO: dispositionField, Operator: 'lik', RSO: w, RSO_IsMailMerged: false },
      { SubConOp: 'And', LSO_Type: 'DateTime', LSO: 'ActivityTime', Operator: 'eq', RSO: 'opt-all-time' },
    ] })
  })
  return JSON.stringify({ GrpConOp: 'And', Conditions: conds, QueryTimeZone: 'India Standard Time' })
}

// Queued is a much bigger, unfiltered set than QL (low thousands, not low hundreds) --
// confirmed ActivityEvent_Note IS filterable as a plain RowCondition (unlike the broken
// FromDate/ToDate path), so this stays a fast, single, count-only call (PageSize 1, we
// only read RecordCount) rather than fetching and paginating through every queued row.
function buildQueuedAdvancedSearch(code, dateKeyword, queuedNote) {
  return JSON.stringify({
    GrpConOp: 'And',
    Conditions: [{
      Type: 'Activity', ConOp: 'and', IsFilterCondition: true,
      RowCondition: [
        { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
        { SubConOp: 'And', LSO: 'CreatedOn', LSO_Type: 'DateTime', Operator: 'eq', RSO: dateKeyword },
        { SubConOp: 'And', LSO: 'ActivityEvent_Note', LSO_Type: 'String', Operator: 'eq', RSO: queuedNote },
      ],
    }],
    QueryTimeZone: 'India Standard Time',
  })
}

// Same shape as buildQueuedAdvancedSearch, plus one more AND'd condition on a given
// field -- used to get a fast, exact, count-only split of Queued by a field value
// (e.g. Futwork Ai Project contains "DNP") without pulling and paginating through every
// queued row. "lik" is LeadSquared's own contains/substring operator (see
// LIVE_QL_CONTAINS_WORDS above), so this covers both "equals DNP" and "contains DNP" in
// one shot.
function buildQueuedFieldContainsSearch(code, dateKeyword, queuedNote, field, containsValue) {
  return JSON.stringify({
    GrpConOp: 'And',
    Conditions: [{
      Type: 'Activity', ConOp: 'and', IsFilterCondition: true,
      RowCondition: [
        { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
        { SubConOp: 'And', LSO: 'CreatedOn', LSO_Type: 'DateTime', Operator: 'eq', RSO: dateKeyword },
        { SubConOp: 'And', LSO: 'ActivityEvent_Note', LSO_Type: 'String', Operator: 'eq', RSO: queuedNote },
        { SubConOp: 'And', LSO: field, LSO_Type: 'String', Operator: 'lik', RSO: containsValue },
      ],
    }],
    QueryTimeZone: 'India Standard Time',
  })
}

async function runActivityAdvancedSearch(creds, code, advancedSearchStr, includeCsv, pageSize) {
  const data = await leadsquaredPost('/v2/ProspectActivity.svc/Activity/Retrieve/BySearchParameter', creds, {
    ActivityEvent: code,
    AdvancedSearch: advancedSearchStr,
    Paging: { PageIndex: 1, PageSize: pageSize || 1000 },
    Sorting: { ColumnName: 'CreatedOn', Direction: 1 },
    ...(includeCsv ? { Columns: { Include_CSV: includeCsv } } : {}),
  })
  return { recordCount: (data && data.RecordCount) || 0, rows: (data && data.List) || [] }
}

// Same endpoint as runActivityAdvancedSearch above, but loops every page via the file's own
// fetchAllPages helper instead of only ever asking for PageIndex 1. A single day's QL volume
// (150-350/channel) always fit in one page of 1000, so that was never a real bug -- but a
// wide window like "Last Month" (confirmed live: 5,083 Human + 3,566 AI QLs) silently capped
// at exactly 1000+1000=2000 rows while the RecordCount-based "of X unfiltered" KPI sub-labels
// kept reporting the true, uncapped totals -- Total QLs read 2,000 instead of the real 8,649,
// and the Records table/filtering/distribution/export were all quietly limited to the same
// capped 2,000. LIVE_QL_MAX_PAGES=20 (20,000 rows/channel) is comfortably above any real
// monthly volume seen so far; `truncated` is still returned honestly if that cap is ever hit.
const LIVE_QL_MAX_PAGES = 20
async function runActivityAdvancedSearchAll(creds, code, advancedSearchStr, includeCsv, maxPages) {
  let recordCount = 0
  const fetchPage = async (pageIndex, pageSize) => {
    const data = await leadsquaredPost('/v2/ProspectActivity.svc/Activity/Retrieve/BySearchParameter', creds, {
      ActivityEvent: code,
      AdvancedSearch: advancedSearchStr,
      Paging: { PageIndex: pageIndex, PageSize: pageSize },
      Sorting: { ColumnName: 'CreatedOn', Direction: 1 },
      ...(includeCsv ? { Columns: { Include_CSV: includeCsv } } : {}),
    })
    recordCount = (data && data.RecordCount) || recordCount
    return (data && data.List) || []
  }
  const { rows } = await fetchAllPages(fetchPage, maxPages)
  return { recordCount, rows }
}

async function fetchLiveQlChannel(creds, channelKey, dateKeyword) {
  const ch = LIVE_QL_CHANNELS[channelKey]
  if (!ch) throw new Error('Unknown channel: ' + channelKey)
  const qlSearch = buildQlAdvancedSearch(ch.code, ch.dispositionField, dateKeyword, ch.dispositionExact, null)
  const queuedSearch = buildQueuedAdvancedSearch(ch.code, dateKeyword, ch.queuedNote)
  const includeCsv = ['ProspectActivityId', 'RelatedProspectId', 'CreatedOn', ...Object.values(ch.fields)].join(',')
  // AI-only: Futwork sometimes recycles a Human "Did Not Pick" lead straight into the AI
  // queue instead of it being a genuinely new/fresh lead -- tagged via Futwork Ai Project
  // (mx_Custom_32) containing "DNP" (confirmed live 2026-09-17). A second fast, count-only
  // query (same shape as Queued, one extra AND'd condition) gets this split with zero
  // extra pagination cost -- Human queued leads have no such recycling concept.
  const dnpSearch = channelKey === 'ai'
    ? buildQueuedFieldContainsSearch(ch.code, dateKeyword, ch.queuedNote, ch.fields.futworkAiProject, 'DNP')
    : null
  const [qlResult, queuedResult, dnpResult] = await Promise.all([
    runActivityAdvancedSearchAll(creds, ch.code, qlSearch, includeCsv, LIVE_QL_MAX_PAGES),
    // Queued is count-only (PageSize 1, we only ever read RecordCount) -- unaffected by the
    // pagination bug above, since fetchLiveQlMetrics never reads its `rows`.
    runActivityAdvancedSearch(creds, ch.code, queuedSearch, null, 1),
    dnpSearch ? runActivityAdvancedSearch(creds, ch.code, dnpSearch, null, 1) : Promise.resolve({ recordCount: 0 }),
  ])
  const rows = qlResult.rows.map(r => {
    const mapped = { id: r.ProspectActivityId, prospectId: r.RelatedProspectId, createdOn: r.CreatedOn }
    Object.keys(ch.fields).forEach(k => { mapped[k] = r[ch.fields[k]] || null })
    return mapped
  })
  // truncated: true means the QL count for this channel/window exceeded LIVE_QL_MAX_PAGES*1000
  // rows -- not expected at real volumes but surfaced honestly rather than silently dropped.
  const queuedDnp = dnpResult.recordCount
  return {
    qlCount: qlResult.recordCount, queuedCount: queuedResult.recordCount,
    // queuedFresh is only meaningful for AI (Human has queuedDnp always 0, so it just
    // equals queuedCount there).
    queuedDnp, queuedFresh: queuedResult.recordCount - queuedDnp,
    rows, truncated: qlResult.recordCount > rows.length,
  }
}

async function fetchLiveQlMetrics(creds, { date }) {
  const dateKeyword = LIVE_QL_DATE_KEYWORDS[date] || LIVE_QL_DATE_KEYWORDS.today
  const [human, ai] = await Promise.all([
    fetchLiveQlChannel(creds, 'human', dateKeyword),
    fetchLiveQlChannel(creds, 'ai', dateKeyword),
  ])
  return {
    date: date && LIVE_QL_DATE_KEYWORDS[date] ? date : 'today',
    human, ai,
    totalQL: human.qlCount + ai.qlCount,
    totalQueued: human.queuedCount + ai.queuedCount,
    // Human queued has no DNP-recycling concept (queuedDnp always 0 there), so this is
    // just Human's full count plus AI's fresh-only count.
    totalQueuedFresh: human.queuedCount + ai.queuedFresh,
    fieldLabels: {
      country: 'Country', preferredDegree: 'Preferred Degree', intake: 'Intake',
      disposition: 'Disposition', callDuration: 'Call Duration', dispositionReason: 'Disposition Reason',
      opportunityType: 'Opportunity Type', opportunityCateredBy: 'Catered By', budget: 'Budget',
      highestQualification: 'Highest Qualification', firstCampaignName: 'First Campaign Name',
      validPassport: 'Valid Passport', currentDegreeStatus: 'Current Degree Status',
      firstChannelSource: 'First Channel Source', programPreference: 'Program Preference',
      firstContactChannel: 'First Contact Channel', callStatus: 'Call Status',
      currentCity: 'Current City', preferredMode: 'Preferred Mode', preferredCourse: 'Preferred Course',
      futworkProject: 'Futwork Project', futworkAiProject: 'Futwork Ai Project', opportunityId: 'Opportunity ID',
    },
  }
}

// Enriches Live QL rows with their linked Opportunity's Owner, real Created On, and
// current owner-assignment timestamp -- none of these live on the Activity object
// itself (they're Opportunity-level fields).
//
// v1 of this called GetOpportunityDetails once PER opportunityId -- a genuine N+1
// pattern, rate-limit risk on any wide date window (thousands of distinct QLs). Fixed
// by switching to Opportunity/Retrieve/BySearchParameter -- the SAME bulk search
// endpoint fetchLeadSquaredOpportunities (the Opportunities tab) already uses -- with
// one OR'd RowCondition per id (LSO 'ProspectActivityId', confirmed live 2026-09-11 to
// be this endpoint's own alias for the Opportunity's own ID despite the confusing
// name -- 'OpportunityId'/'Id' as the LSO both silently returned zero rows). This
// resolves an entire batch (confirmed live: 275 ids, one request, 740ms) instead of
// one LeadSquared call per opportunity -- no per-record rate-limit exposure at all.
// Include_CSV pulls Owner/CreatedOn/mx_Custom_94 directly on the bulk rows -- verified
// to return byte-identical values to the old per-record GetOpportunityDetails call for
// the same ids. LIVE_QL_OWNER_BULK_MAX bounds one request's OR-chain size (payload
// stays well under typical request-size limits even at several hundred ids); a caller
// needing more should call this again with the next batch, same as before.
//
// Confirmed live (2026-09-11, 15 real opportunities sampled across both channels) which
// of the account's own "assignment" fields are actually populated: "First assigned to" /
// "First assigned on" (the fields literally named "first") are unused on this account --
// 0 of 15 had any value. "Current Owner Assignment Time" (mx_Custom_94) was populated on
// 15 of 15, so that's what's surfaced here (clearly labeled as "current", not
// misrepresented as "first").
// Sales Group is NOT a field on the Opportunity object at all -- confirmed live against
// the real 107-field Opportunity schema (GetOpportunityTypeMetadata, event code 12003),
// zero fields named or resembling "sales"/"group". It's a property of the OWNER (the
// assigned User) instead. IMPORTANT: Users.Get (fetchLeadSquaredUsersRaw, used for name
// resolution above) returns group membership as `MemberOfGroups` -- an unconfirmed shape
// this codebase has never actually parsed (see fetchLeadSquaredTeamUsers' own comment,
// "Groups comes back as a comma-joined STRING here, not an array like Users.Get's
// MemberOfGroups"). Reusing THAT field directly here was tried first and shipped a real
// bug (every owner showed a dash even when confirmed, via Team Mapping, to have real
// groups) -- fixed by instead reusing fetchLeadSquaredTeamUsers' own already-proven
// `.groups` (from User/AdvancedSearch's comma-separated `Groups` CSV field, confirmed
// live to reconcile exactly with LeadSquared's own Manage > Sales Groups screen). A user
// can belong to MULTIPLE groups at once (confirmed live, e.g. a real owner in 4 groups
// simultaneously) or none -- joined into one comma-separated string per owner here.
let _lsqUserGroupsCache = null
async function fetchLeadSquaredUserGroupsMap(creds) {
  if (_lsqUserGroupsCache) return _lsqUserGroupsCache
  const rows = await fetchLeadSquaredTeamUsers(creds)
  const byId = {}
  rows.forEach(u => { byId[u.id] = Array.isArray(u.groups) ? u.groups : [] })
  _lsqUserGroupsCache = byId
  return byId
}

// Both OpportunityManagement.svc's and ProspectActivity.svc's AdvancedSearch endpoints
// return CreatedOn/ModifiedOn as a "YYYY-MM-DD HH:mm:ss" string that is actually UTC
// wall-clock time, despite the request's own QueryTimeZone: 'India Standard Time'
// field -- confirmed live 2026-09-22 by comparing a real Opportunity's raw CreatedOn
// string against the SAME record's GetOpportunityDetails .NET /Date(epochMs)/ field
// (an unambiguous absolute instant): both agree the string IS the UTC instant, not
// IST. LeadSquared's own web UI displays these fields converted to the account's IST
// timezone, so showing this raw string as-is reads 5.5 hours earlier than what a user
// sees on LeadSquared's own page -- confirmed the direct cause of a user report that
// "Attempted, Not Closed"'s Opportunity Created On column didn't match LeadSquared's
// own page for the same Opportunity. This mirrors an identical, previously
// investigated finding for ProspectActivity.svc's own CreatedOn (2026-09-17's "9pm
// cutoff" investigation, Live QLs) that was never retrofitted into any live display --
// scoped here to just the two Opportunity-level fetches that power this page.
function lsqUtcStringToIst(v) {
  if (!v || typeof v !== 'string') return v
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/)
  if (!m) return v
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
  const ist = new Date(utcMs + 5.5 * 60 * 60 * 1000)
  const pad = n => String(n).padStart(2, '0')
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())} ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}`
}

// A genuine QL outcome on either channel's own disposition field -- the SAME rule
// already established and live-verified against LeadSquared's own UI counts for Live
// QLs (see LIVE_QL_CONTAINS_WORDS's own comment): an exact match on that channel's
// qualifying disposition string, or the disposition text containing one of the 4
// confirmed substrings. Used to keep a genuinely-qualified Opportunity (QL'd on
// EITHER channel) out of "Not Attempted"/"Attempted, Not Closed" -- both of those
// tables' own match logic is an OR across the two channel fields, so a row can
// otherwise be included via one channel's non-QL/placeholder value while the OTHER
// channel's field happens to hold a real QL outcome, which a user correctly reads as
// "why is a QL disposition showing up on a supposedly non-QL page."
function isQlDispositionValue(channelKey, value) {
  if (!value) return false
  const ch = LIVE_QL_CHANNELS[channelKey]
  if (ch && value === ch.dispositionExact) return true
  const lower = value.toLowerCase()
  return LIVE_QL_CONTAINS_WORDS.some(w => lower.includes(w))
}

// "Not Attempted" -- Opportunities whose own Last Disposition field (mx_Custom_100
// Human / mx_Custom_58 AI) is still sitting on one of Futwork's own queue-status
// placeholder strings, meaning the lead was routed to Futwork/Futwork AI but no
// actual call has ever come back with a real disposition yet. Confirmed live
// 2026-09-11/12 (see fetchLiveQlOpportunityOwners's own history) that these
// "Call queued successfully at ..." strings are real values LeadSquared writes into
// these same two Opportunity fields alongside genuine dispositions -- this reuses
// that exact field pair, just matching a different, narrower set of values.
const NOT_ATTEMPTED_HUMAN_VALUES = ['Call queued successfully at Futwork']
const NOT_ATTEMPTED_AI_VALUES = ['Call queued successfully at Futwork AI', 'Call queued successfully at AI Futwork']
const NOT_ATTEMPTED_MAX_PAGES = 30
// Custom range has no opt-* keyword to scope it server-side, so it still needs a
// broad, unscoped-by-date fetch -- raised well past the preset case's needs, but
// fetched in safe chunks (see fetchAllPagesChunked) rather than firing every page
// at once, to stay well clear of LeadSquared's own real rate limit.
const NOT_ATTEMPTED_CUSTOM_MAX_PAGES = 100
const NOT_ATTEMPTED_CHUNK_SIZE = 8

function buildNotAttemptedOpportunitySearch(dateKeyword) {
  // Base filter is ActivityEvent=12003, optionally plus a CreatedOn=opt-* keyword
  // condition -- confirmed live elsewhere in this file (the Opportunity-field-values
  // investigation) that LeadSquared's opt-today/opt-this-month/etc keywords DO scope
  // this exact endpoint's search server-side, even though a literal CreatedOn
  // "between" two explicit dates 400s (see fetchLeadSquaredOpportunities's own
  // comment above). When no keyword is given (a custom range), no CreatedOn
  // condition is added at all and the caller filters by since/until client-side
  // after a broader, unscoped fetch instead.
  const baseRow = [{ SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' }]
  if (dateKeyword) baseRow.push({ SubConOp: 'And', LSO: 'CreatedOn', LSO_Type: 'DateTime', Operator: 'eq', RSO: dateKeyword })
  const conds = [{ Type: 'Activity', ConOp: 'and', IsFilterCondition: true, RowCondition: baseRow }]
  NOT_ATTEMPTED_HUMAN_VALUES.forEach(v => conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' },
    { SubConOp: 'And', LSO: 'mx_Custom_100', LSO_Type: 'String', Operator: 'eq', RSO: v },
  ] }))
  NOT_ATTEMPTED_AI_VALUES.forEach(v => conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' },
    { SubConOp: 'And', LSO: 'mx_Custom_58', LSO_Type: 'String', Operator: 'eq', RSO: v },
  ] }))
  return JSON.stringify({ GrpConOp: 'And', Conditions: conds, QueryTimeZone: 'India Standard Time' })
}

async function fetchNotAttemptedOpportunities(creds, { since, until, datePreset }) {
  const dateKeyword = datePreset && LIVE_QL_DATE_KEYWORDS[datePreset]
  const advancedSearch = buildNotAttemptedOpportunitySearch(dateKeyword)
  const fetchPage = (pageIndex, pageSize) => leadsquaredPost('/v2/OpportunityManagement.svc/Retrieve/BySearchParameter', creds, {
    OpportunityEventCode: 12003,
    AdvancedSearch: advancedSearch,
    Paging: { PageIndex: pageIndex, PageSize: pageSize },
    Sorting: { ColumnName: 'CreatedOn', Direction: 1 },
    // Confirmed live 2026-09-19: explicitly naming 'OpportunityId' in Include_CSV makes
    // this endpoint return OpportunityId:null for every row. OpportunityId belongs to a
    // small fixed set of system fields (OpportunityEventType, RelatedProspectId,
    // OpportunityEvent, CreatedOn, ModifiedOn, OpportunityId) that come back automatically
    // whenever Include_CSV is used at all -- UNLESS one of them is ALSO explicitly
    // re-named in the CSV, which nulls that one specific field out. So Include_CSV here
    // deliberately lists only the fields that aren't already free (Owner, Status, and the
    // two custom disposition fields) -- OpportunityId/CreatedOn/RelatedProspectId are read
    // below without ever being named in this list.
    Columns: { Include_CSV: 'Owner,Status,mx_Custom_100,mx_Custom_58' },
  }).then(data => (Array.isArray(data && data.List) ? data.List : []))
  const pageFetch = dateKeyword
    ? fetchAllPages(fetchPage, NOT_ATTEMPTED_MAX_PAGES)
    : fetchAllPagesChunked(fetchPage, NOT_ATTEMPTED_CUSTOM_MAX_PAGES, NOT_ATTEMPTED_CHUNK_SIZE)
  const [{ rows: raw, truncated }, ownerMap, groupsMap] = await Promise.all([
    pageFetch,
    fetchLeadSquaredUsersMap(creds),
    fetchLeadSquaredUserGroupsMap(creds),
  ])
  const contactNames = await fetchLeadSquaredContactNames(creds, raw.map(r => r.RelatedProspectId)).catch(() => ({}))
  let rows = raw
    .filter(r => !isQlDispositionValue('human', r.mx_Custom_100) && !isQlDispositionValue('ai', r.mx_Custom_58))
    .map(r => {
      const humanQueued = NOT_ATTEMPTED_HUMAN_VALUES.includes(r.mx_Custom_100)
      const aiQueued = NOT_ATTEMPTED_AI_VALUES.includes(r.mx_Custom_58)
      return {
        opportunityId: r.OpportunityId,
        prospectId: r.RelatedProspectId || null,
        contactName: r.RelatedProspectId ? (contactNames[r.RelatedProspectId] || null) : null,
        createdOn: lsqUtcStringToIst(r.CreatedOn) || null,
        status: r.Status || null,
        channel: humanQueued && aiQueued ? 'Human + AI' : humanQueued ? 'Human' : 'AI',
        humanDisposition: r.mx_Custom_100 || null,
        aiDisposition: r.mx_Custom_58 || null,
        ownerId: r.Owner || null,
        ownerName: r.Owner ? resolveOwnerName(ownerMap, r.Owner) : null,
        ownerSalesGroups: r.Owner ? (groupsMap[r.Owner] || []).join(', ') : null,
      }
    })
  if (since) rows = rows.filter(r => !r.createdOn || r.createdOn >= since + ' 00:00:00')
  if (until) rows = rows.filter(r => !r.createdOn || r.createdOn <= until + ' 23:59:59')
  return { rows, totalFetched: raw.length, truncated }
}

// "Attempted, Not Closed" -- a real call WAS made (the disposition is a genuine
// terminal outcome, not a QL and not one of the NOT_ATTEMPTED placeholders above),
// but the agent never closed the Opportunity out -- Status is still "Open" when it
// should have been moved to "Lost". Value lists below are the real, non-QL,
// non-placeholder dispositions already confirmed present on this account (see this
// session's own investigation into the Opportunity-level disposition fields) --
// deliberately a positive list (LeadSquared has no confirmed working "not equal"
// Advanced Search operator on this endpoint) rather than a negation, so a brand-new
// disposition string that shows up later would silently NOT appear here until this
// list is extended -- an accepted, disclosed tradeoff, same one already made
// elsewhere in this file for the same reason (e.g. the older QL/non-QL value lists).
const ATTEMPTED_NONQL_HUMAN_VALUES = [
  'Not Connected', 'Not Interested', 'Busy or Improper Response', 'Voicemail', 'Disqualified',
  'Language Barrier', 'Wrong Number', 'Unprocessed', 'Schedule Call Back', 'Alternate Details Collected',
  'Interested in IVY100', 'Already Enrolled With Leverage', 'Require Loan Assistance', 'Redial', 'Require Accommodation',
]
const ATTEMPTED_NONQL_AI_VALUES = [
  'Not Connected', 'Busy or Improper Response', 'Not Interested', 'Disqualified', 'Language Barrier',
  'Voicemail', 'Wrong Number', 'Schedule Call Back', 'Already Enrolled with Leverage', 'NA', '12th Underage',
]
// This bucket is far higher-volume than Not Attempted (a real call being attempted
// and left open is common; a lead sitting untouched at "queued" is rare) -- confirmed
// live 2026-09-21: an unscoped fetch hit 30,000+ rows within just a ~20-day window.
// Both preset AND custom-range paths use the chunked fetch with a raised cap here.
const ATTEMPTED_NOT_CLOSED_PRESET_MAX_PAGES = 80
const ATTEMPTED_NOT_CLOSED_CUSTOM_MAX_PAGES = 150
const ATTEMPTED_NOT_CLOSED_CHUNK_SIZE = 8

function buildAttemptedNotClosedOpportunitySearch(dateKeyword) {
  // Status=Open as a RowCondition on this same base filter is confirmed working
  // (used the same way in this file's own live_ql_open_nonql_debug-style investigation).
  // dateKeyword (an opt-* preset) is optional -- same reasoning as
  // buildNotAttemptedOpportunitySearch above: scopes the search server-side for the
  // 6 fixed presets, omitted entirely for a custom range.
  const baseRow = [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' },
    { SubConOp: 'And', LSO: 'Status', LSO_Type: 'String', Operator: 'eq', RSO: 'Open' },
  ]
  if (dateKeyword) baseRow.push({ SubConOp: 'And', LSO: 'CreatedOn', LSO_Type: 'DateTime', Operator: 'eq', RSO: dateKeyword })
  const conds = [{ Type: 'Activity', ConOp: 'and', IsFilterCondition: true, RowCondition: baseRow }]
  ATTEMPTED_NONQL_HUMAN_VALUES.forEach(v => conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' },
    { SubConOp: 'And', LSO: 'mx_Custom_100', LSO_Type: 'String', Operator: 'eq', RSO: v },
  ] }))
  ATTEMPTED_NONQL_AI_VALUES.forEach(v => conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' },
    { SubConOp: 'And', LSO: 'mx_Custom_58', LSO_Type: 'String', Operator: 'eq', RSO: v },
  ] }))
  return JSON.stringify({ GrpConOp: 'And', Conditions: conds, QueryTimeZone: 'India Standard Time' })
}

async function fetchAttemptedNotClosedOpportunities(creds, { since, until, datePreset }) {
  const dateKeyword = datePreset && LIVE_QL_DATE_KEYWORDS[datePreset]
  const advancedSearch = buildAttemptedNotClosedOpportunitySearch(dateKeyword)
  const fetchPage = (pageIndex, pageSize) => leadsquaredPost('/v2/OpportunityManagement.svc/Retrieve/BySearchParameter', creds, {
    OpportunityEventCode: 12003,
    AdvancedSearch: advancedSearch,
    Paging: { PageIndex: pageIndex, PageSize: pageSize },
    Sorting: { ColumnName: 'CreatedOn', Direction: 1 },
    // Same Include_CSV quirk as fetchNotAttemptedOpportunities above -- never name
    // OpportunityId/CreatedOn/RelatedProspectId here, they come back for free.
    Columns: { Include_CSV: 'Owner,Status,mx_Custom_100,mx_Custom_58' },
  }).then(data => (Array.isArray(data && data.List) ? data.List : []))
  const pageFetch = fetchAllPagesChunked(
    fetchPage,
    dateKeyword ? ATTEMPTED_NOT_CLOSED_PRESET_MAX_PAGES : ATTEMPTED_NOT_CLOSED_CUSTOM_MAX_PAGES,
    ATTEMPTED_NOT_CLOSED_CHUNK_SIZE,
  )
  const [{ rows: raw, truncated }, ownerMap, groupsMap] = await Promise.all([
    pageFetch,
    fetchLeadSquaredUsersMap(creds),
    fetchLeadSquaredUserGroupsMap(creds),
  ])
  const contactNames = await fetchLeadSquaredContactNames(creds, raw.map(r => r.RelatedProspectId)).catch(() => ({}))
  // A row can match this table's base OR-across-fields filter via one channel's
  // genuinely non-QL/placeholder value while the OTHER channel's own field already
  // holds a real QL outcome (the Opportunity WAS actually qualified via that other
  // channel) -- excluded here rather than shown as if this table were only ever
  // non-QL, matching the page's own stated definition. See isQlDispositionValue.
  let rows = raw
    .filter(r => !isQlDispositionValue('human', r.mx_Custom_100) && !isQlDispositionValue('ai', r.mx_Custom_58))
    .map(r => {
      const humanHit = ATTEMPTED_NONQL_HUMAN_VALUES.includes(r.mx_Custom_100)
      const aiHit = ATTEMPTED_NONQL_AI_VALUES.includes(r.mx_Custom_58)
      return {
        opportunityId: r.OpportunityId,
        prospectId: r.RelatedProspectId || null,
        contactName: r.RelatedProspectId ? (contactNames[r.RelatedProspectId] || null) : null,
        createdOn: lsqUtcStringToIst(r.CreatedOn) || null,
        status: r.Status || null,
        channel: humanHit && aiHit ? 'Human + AI' : humanHit ? 'Human' : 'AI',
        humanDisposition: r.mx_Custom_100 || null,
        aiDisposition: r.mx_Custom_58 || null,
        ownerId: r.Owner || null,
        ownerName: r.Owner ? resolveOwnerName(ownerMap, r.Owner) : null,
        ownerSalesGroups: r.Owner ? (groupsMap[r.Owner] || []).join(', ') : null,
      }
    })
  if (since) rows = rows.filter(r => !r.createdOn || r.createdOn >= since + ' 00:00:00')
  if (until) rows = rows.filter(r => !r.createdOn || r.createdOn <= until + ' 23:59:59')
  return { rows, totalFetched: raw.length, truncated }
}

// "Disposition Status" -- an ACTIVITY-level field (not Opportunity), confirmed live
// 2026-09-21 via GetActivitySetting: mx_Custom_29 on Human (234), mx_Custom_10 on AI
// (253) -- same DisplayName, different schema key per activity type, same pattern as
// every other custom field pair in this file. Used on the "Attempted, Not Closed"
// table to show the real disposition-status value straight off the specific
// post-call Activity that set the Opportunity's current disposition, matched to each
// row by contact (RelatedProspectId) + channel. Fetched lazily/in the background from
// the frontend (see disposition_status_lookup dispatch below), never eagerly for
// every row up front -- same reasoning as every other bulk enrichment in this file.
const DISPOSITION_STATUS_FIELD = { human: 'mx_Custom_29', ai: 'mx_Custom_10' }
const DISPOSITION_STATUS_BULK_MAX = 500

function buildDispositionStatusSearch(code, postNote, ids) {
  const conds = [{ Type: 'Activity', ConOp: 'and', IsFilterCondition: true, RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
    { SubConOp: 'And', LSO: 'ActivityEvent_Note', LSO_Type: 'String', Operator: 'eq', RSO: postNote },
  ] }]
  ids.forEach(id => conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
    { SubConOp: 'And', LSO: 'RelatedProspectId', LSO_Type: 'String', Operator: 'eq', RSO: id },
  ] }))
  return JSON.stringify({ GrpConOp: 'And', Conditions: conds, QueryTimeZone: 'India Standard Time' })
}

async function fetchDispositionStatusMap(creds, channelKey, prospectIds) {
  const ch = LIVE_QL_CHANNELS[channelKey]
  const field = DISPOSITION_STATUS_FIELD[channelKey]
  const ids = [...new Set((prospectIds || []).filter(Boolean))]
  if (!ch || !field || !ids.length) return {}
  const chunks = []
  for (let i = 0; i < ids.length; i += DISPOSITION_STATUS_BULK_MAX) chunks.push(ids.slice(i, i + DISPOSITION_STATUS_BULK_MAX))
  const results = await Promise.all(chunks.map(chunk => {
    const search = buildDispositionStatusSearch(ch.code, ch.postNote, chunk)
    return runActivityAdvancedSearchAll(creds, ch.code, search, `RelatedProspectId,CreatedOn,${field}`, LIVE_QL_MAX_PAGES)
  }))
  // A prospect can have more than one post-call Activity of this type over time
  // (re-queued and called again later) -- keep only the most recent per prospect.
  const latestByProspect = {}
  results.forEach(r => (r.rows || []).forEach(row => {
    const pid = row.RelatedProspectId
    if (!pid) return
    const existing = latestByProspect[pid]
    if (!existing || (row.CreatedOn || '') > (existing.CreatedOn || '')) latestByProspect[pid] = row
  }))
  const out = {}
  Object.keys(latestByProspect).forEach(pid => { out[pid] = latestByProspect[pid][field] || null })
  return out
}

// Attempt count -- "how many post-call activities came back after the most recent
// queue event" per channel, per contact. Confirmed with the user (2026-09-21): scoped
// PER QUEUE EPISODE, i.e. only post-call Activities that happened after the LATEST
// queue event of that channel count -- an older attempt from before a re-queue
// shouldn't inflate the current episode's count. Standard SOP: Human attempts up to 6
// times before a DNP transfer to AI; AI attempts up to 8 times (fresh or transferred)
// -- this count is what lets someone check whether a contact was actually called
// "enough" before being left open.
// Needs the FULL activity history per contact (not just the latest, unlike Disposition
// Status above) -- deliberately fetched lazily for whatever page is on screen, not the
// whole loaded dataset, since this is a heavier per-contact fetch than a single-latest
// lookup (confirmed with the user: current-page-only is fine here).
function buildProspectActivityHistorySearch(code, ids) {
  const conds = [{ Type: 'Activity', ConOp: 'and', IsFilterCondition: true, RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
  ] }]
  ids.forEach(id => conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: String(code) },
    { SubConOp: 'And', LSO: 'RelatedProspectId', LSO_Type: 'String', Operator: 'eq', RSO: id },
  ] }))
  return JSON.stringify({ GrpConOp: 'And', Conditions: conds, QueryTimeZone: 'India Standard Time' })
}

const ATTEMPT_COUNT_BULK_MAX = 500
async function fetchAttemptCountMap(creds, channelKey, prospectIds) {
  const ch = LIVE_QL_CHANNELS[channelKey]
  const ids = [...new Set((prospectIds || []).filter(Boolean))]
  if (!ch || !ids.length) return {}
  const chunks = []
  for (let i = 0; i < ids.length; i += ATTEMPT_COUNT_BULK_MAX) chunks.push(ids.slice(i, i + ATTEMPT_COUNT_BULK_MAX))
  const results = await Promise.all(chunks.map(chunk => {
    const search = buildProspectActivityHistorySearch(ch.code, chunk)
    return runActivityAdvancedSearchAll(creds, ch.code, search, 'RelatedProspectId,CreatedOn,ActivityEvent_Note', LIVE_QL_MAX_PAGES)
  }))
  const byProspect = {}
  results.forEach(r => (r.rows || []).forEach(row => {
    const pid = row.RelatedProspectId
    if (!pid) return
    ;(byProspect[pid] = byProspect[pid] || []).push({ createdOn: row.CreatedOn || '', note: row.ActivityEvent_Note })
  }))
  const out = {}
  Object.keys(byProspect).forEach(pid => {
    const events = byProspect[pid].slice().sort((a, b) => a.createdOn.localeCompare(b.createdOn))
    let lastQueueIdx = -1
    events.forEach((e, i) => { if (e.note === ch.queuedNote) lastQueueIdx = i })
    // No queue event found in this fetch (window/data edge case) -- fall back to
    // counting every post-call activity rather than silently reporting 0.
    const afterQueue = lastQueueIdx === -1 ? events : events.slice(lastQueueIdx + 1)
    const postCalls = afterQueue.filter(e => e.note === ch.postNote)
    // lastAttemptOn -- the real timestamp of the most recent actual call attempt
    // (a genuine "Post call response from Futwork[/AI]" activity, not a generic
    // last-modified field), converted from this endpoint's own UTC-labeled-as-IST
    // CreatedOn (see lsqUtcStringToIst's own comment) -- powers the "Attempts
    // Complete / In Progress / Stalled" status column: a day with zero real calls
    // is the actual signal, not a proxy.
    const last = postCalls.length ? postCalls[postCalls.length - 1].createdOn : null
    out[pid] = { count: postCalls.length, lastAttemptOn: last ? lsqUtcStringToIst(last) : null }
  })
  ids.forEach(id => { if (!(id in out)) out[id] = { count: 0, lastAttemptOn: null } })
  return out
}

const LIVE_QL_OWNER_BULK_MAX = 500
async function fetchLiveQlOpportunityOwners(creds, opportunityIds) {
  const ids = [...new Set((opportunityIds || []).filter(Boolean))].slice(0, LIVE_QL_OWNER_BULK_MAX)
  if (!ids.length) return []
  const conds = [{ Type: 'Activity', ConOp: 'and', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' },
  ], IsFilterCondition: true }]
  ids.forEach(id => conds.push({ Type: 'Activity', ConOp: 'or', RowCondition: [
    { SubConOp: 'And', LSO: 'ActivityEvent', LSO_Type: 'PAEvent', Operator: 'eq', RSO: '12003' },
    { SubConOp: 'And', LSO: 'ProspectActivityId', LSO_Type: 'String', Operator: 'eq', RSO: id },
  ] }))
  const advancedSearch = JSON.stringify({ GrpConOp: 'And', Conditions: conds, QueryTimeZone: 'India Standard Time' })
  const [ownerMap, groupsMap, data] = await Promise.all([
    fetchLeadSquaredUsersMap(creds),
    fetchLeadSquaredUserGroupsMap(creds),
    leadsquaredPost('/v2/OpportunityManagement.svc/Retrieve/BySearchParameter', creds, {
      OpportunityEventCode: 12003,
      AdvancedSearch: advancedSearch,
      Paging: { PageIndex: 1, PageSize: 1000 },
      Sorting: { ColumnName: 'CreatedOn', Direction: 1 },
      // Status/mx_Custom_2 (Stage) are the Opportunity's own pipeline state -- distinct
      // from the Activity's own Disposition/Call Status. mx_Custom_12/13/15/16/56 all
      // confirmed live 2026-09-12 against a real, populated opportunity (values matched
      // an earlier direct GetOpportunityDetails call for the same record exactly).
      Columns: { Include_CSV: 'Owner,CreatedOn,mx_Custom_94,Status,mx_Custom_2,mx_Custom_12,mx_Custom_13,mx_Custom_15,mx_Custom_16,mx_Custom_56' },
    }),
  ])
  const byId = {}
  ;(Array.isArray(data && data.List) ? data.List : []).forEach(r => { if (r.OpportunityId) byId[r.OpportunityId] = r })
  return ids.map(id => {
    const r = byId[id]
    if (!r) return { opportunityId: id, error: 'not found' }
    return {
      opportunityId: id,
      ownerId: r.Owner || null,
      createdOn: r.CreatedOn || null,
      ownerAssignedOn: r.mx_Custom_94 || null,
      ownerName: r.Owner ? resolveOwnerName(ownerMap, r.Owner) : null,
      ownerSalesGroups: r.Owner ? (groupsMap[r.Owner] || []).join(', ') : null,
      status: r.Status || null,
      stage: r.mx_Custom_2 || null,
      totalEngagement: r.mx_Custom_12 || null,
      totalSpokenCalls: r.mx_Custom_13 || null,
      lastCalledOn: r.mx_Custom_15 || null,
      lastInteractedOn: r.mx_Custom_16 || null,
      firstCalledOn: r.mx_Custom_56 || null,
    }
  })
}

// ActivityTypes.Get -- lists every activity type configured on this account (code + real
// display name), used to power an Activity Type filter dropdown matching LeadSquared's own
// Manage Activity screen instead of showing raw numeric EventCodes.
async function fetchLeadSquaredActivityTypes(creds) {
  const data = await leadsquaredGet('/v2/ProspectActivity.svc/ActivityTypes.Get', creds)
  const rows = Array.isArray(data) ? data : []
  const types = rows.map(t => ({ code: t.ActivityEvent, name: t.DisplayName || t.ActivityEventName, eventType: t.EventType }))
  return { rows: types, count: types.length }
}

// GetOpportunityTypeMetadata -- real Status/Stage option lists + custom-field display names
// for this account's opportunity type, so a filter UI can show "Stage" / "Won" / "Lost"
// instead of raw mx_Custom_2 / opaque values. Cached in-memory per cold start (metadata is
// effectively static -- it only changes if someone edits Settings > Opportunities in LSQ).
const _lsqOppMetaCache = new Map()
async function fetchLeadSquaredOpportunityMeta(creds, { eventCode }, bypassCache) {
  const code = Number(eventCode) || 12003
  if (!bypassCache && _lsqOppMetaCache.has(code)) return _lsqOppMetaCache.get(code)
  const data = await leadsquaredGet('/v2/OpportunityManagement.svc/GetOpportunityTypeMetadata', creds, { code: String(code) })
  _lsqOppMetaCache.set(code, data)
  return data
}

// Field Schema page, Opportunity side. Same Field shape as GetActivitySetting
// (confirmed live: identical key list -- no field object carries a CreatedOn/
// ModifiedOn/CreatedBy/ModifiedBy PROPERTY the way Leads' own field metadata
// does), so this mirrors fetchLeadSquaredActivitySchema exactly -- EXCEPT for
// dropdown values, and one real distinction worth remembering: LeadSquared's
// Opportunity Type DOES ship real ModifiedOn/ModifiedBy/CreatedOn/CreatedBy
// FIELDS in this same Fields array (SchemaName/DisplayName exactly those,
// DataType DateTime/ActiveUsers, IsReadOnly true) -- confirmed live. They're
// just ordinary per-RECORD audit fields (same concept as any record's own
// created/modified stamp, already surfaced in the drill-down modal's "Full
// record" list), not schema-level "when was this field configured" metadata
// -- so they flow through as normal rows below, not as extra columns. Confirmed
// empirically (a real 500, not a
// guess) that Activity's dropdown-values endpoint explicitly rejects an Opportunity
// code ("Activity field should be of type independent dropdown") -- LeadSquared has
// no separate API for Opportunity dropdown values at all. The only real values
// available are whatever GetOpportunityTypeMetadata embeds directly in a field's own
// OptionSet -- confirmed populated for the built-in "Status" field (Open/Won/Lost as
// a JSON array with a Value per option) but empty for ordinary custom dropdown
// fields like "Stage" (mx_Custom_2). So each field carries its inline options when
// LeadSquared actually provides them, and null when it doesn't -- never a fake
// "View options" button pointed at a call that would 500.
async function fetchLeadSquaredOpportunitySchema(creds, { code, refresh }) {
  const data = await fetchLeadSquaredOpportunityMeta(creds, { eventCode: code }, !!refresh)
  const fields = Array.isArray(data && data.Fields) ? data.Fields
    .slice()
    .sort((a, b) => (a.Sequence || 0) - (b.Sequence || 0))
    .map(f => {
      let inlineOptions = null
      if (f.OptionSet) {
        try {
          const parsed = JSON.parse(f.OptionSet)
          if (Array.isArray(parsed)) inlineOptions = parsed.map(o => o.Value).filter(v => v != null && v !== '')
        } catch (_) { /* OptionSet isn't valid JSON for this field -- leave inlineOptions null */ }
      }
      // Dependent dropdowns (Stage under Status, sub-statuses under a call status) keep
      // their values in DependentOptionSet as [{Parent, Options:[{Value}]}] instead of
      // OptionSet -- confirmed live for event codes 12003 and 12015.
      let dependentOptions = null
      if (f.DependentOptionSet) {
        try {
          const parsed = JSON.parse(f.DependentOptionSet)
          if (Array.isArray(parsed)) {
            const groups = parsed
              .map(g => ({ parent: g.Parent, options: (g.Options || []).map(o => o.Value).filter(v => v != null && v !== '') }))
              .filter(g => g.options.length)
            if (groups.length) dependentOptions = groups
          }
        } catch (_) { /* DependentOptionSet isn't valid JSON for this field -- leave null */ }
      }
      return {
        schemaName: f.SchemaName, displayName: f.DisplayName || f.SchemaName,
        dataType: f.DataType || '', isMandatory: !!f.IsMandatory, inlineOptions,
        dependentOptions, parentField: f.ParentField || null,
      }
    }) : []
  const resolvedCode = (data && (data.EventCode || data.EventCode === 0)) ? data.EventCode : (Number(code) || 12003)
  return { code: String(resolvedCode), displayName: (data && data.DisplayName) || '', fields }
}

// Capture Opportunities (apidocs.leadsquared.com/capture-opportunities/) -- the one write
// API that can create a brand-new Lead automatically if the SearchBy value matches nothing
// (unlike "Add Opportunities in Bulk", which 404s/no-ops on an unknown lead). Per that doc,
// strictly mandatory: at least 1 unique LeadDetails attribute-value pair, an explicit
// "SearchBy" attribute naming which one to match on, and Opportunity.OpportunityEventCode.
// mx_Custom_19 is CONDITIONALLY mandatory (only if this account has "comments on status
// change" enabled) -- not force-required here since that's unverified either way; if it's
// needed, LeadSquared's own MXInvalidActivityFieldsException names it explicitly and is
// surfaced to the caller as-is (via the Status:1/ExceptionMessage check below) rather than
// guessed at up front. Response Status: 0 Success, 1 Failure, 2 PartialSuccess.
//
// Update/replace semantics: by default, if LeadSquared's own duplicate-detection rules match
// an EXISTING opportunity, nothing on it changes -- only a "duplicate detected" activity is
// posted. payload.overwriteFields turns that into a real update: LeadSquared's own
// OverwriteFields (replace non-empty existing values too) and UpdateEmptyFields (also fill in
// whatever's currently blank on the record) flags are both set together, since a caller asking
// to "replace the existing one" wants the whole record to end up matching what was submitted,
// not just the previously-empty half of it.
async function captureLeadSquaredOpportunity(creds, payload) {
  const searchByAttr = String((payload && payload.searchByAttr) || '').trim()
  const searchByValue = String((payload && payload.searchByValue) || '').trim()
  const prospectId = String((payload && payload.prospectId) || '').trim()
  const eventCode = Number(payload && payload.eventCode) || 12003
  if (!searchByAttr || !searchByValue) throw new Error('Pick a lead-matching field (e.g. Email) and enter its value.')

  // LeadSquared's own documented sample payload for this endpoint pairs
  // {"Attribute":"ProspectID", ...} with {"Attribute":"SearchBy","Value":"ProspectId"} --
  // genuinely different casing for the SAME concept (the LeadDetails attribute name is
  // "ProspectID", the SearchBy enum value is "ProspectId", lowercase d). Sending "ProspectID"
  // for both -- what this used to do -- is exactly what produces LeadSquared's real
  // "MXInvalidInputException: Invalid SearchBy value provided" (confirmed live 2026-08-27
  // against a real existing opportunity). Email/Phone/Mobile have no such quirk -- already
  // confirmed working live with the attribute name used verbatim as the SearchBy value.
  const SEARCH_BY_VALUE = { ProspectID: 'ProspectId' }
  const leadDetails = [
    { Attribute: searchByAttr, Value: searchByValue },
    { Attribute: 'SearchBy', Value: SEARCH_BY_VALUE[searchByAttr] || searchByAttr },
  ]
  // Per the same documented sample: whenever ProspectID drives the match, LeadSquared also
  // expects __UseUserDefinedGuid__ alongside it.
  if (searchByAttr === 'ProspectID') {
    leadDetails.push({ Attribute: '__UseUserDefinedGuid__', Value: 'true' })
  }
  // A real, known Lead ID (ProspectID) carried alongside whichever field is actually driving
  // the match. NOT itself used for matching here -- only the SearchBy-named attribute is --
  // but LeadSquared's own sample payload for this endpoint sends multiple simultaneous
  // LeadDetails attributes together (EmailAddress + ProspectID, with SearchBy naming just
  // one), so a second unique attribute alongside the primary one is a documented, supported
  // shape, not a guess. Skipped when ProspectID IS the primary match field -- already covered
  // by the pair above, adding it twice would be redundant.
  if (prospectId && searchByAttr !== 'ProspectID') {
    leadDetails.push({ Attribute: 'ProspectID', Value: prospectId })
  }
  const fields = Array.isArray(payload && payload.fields)
    ? payload.fields.filter(f => f && f.schemaName && String(f.value == null ? '' : f.value).trim() !== '')
    : []
  const replace = !!(payload && payload.overwriteFields)
  const opportunity = {
    OpportunityEventCode: eventCode,
    // LeadSquared genuinely rejects OverwriteFields and UpdateEmptyFields both being true in
    // the same request -- confirmed live 2026-08-27, MXInvalidInputException "OverwriteFields
    // and UpdateEmptyFields both cannot be true". Sending both (the original assumption behind
    // "replace mode") was wrong. OverwriteFields alone is the correct one for "replace the
    // existing one": it overwrites the fields actually being sent, non-empty or not, which is
    // what a real correction (e.g. fixing a misattributed campaign name) needs. UpdateEmptyFields
    // alone means something different -- fill in whatever's CURRENTLY BLANK on the record from
    // this payload -- not exposed as a separate option here since nothing has asked for it yet.
    ...(replace ? { OverwriteFields: true } : {}),
    ...(payload && payload.note ? { OpportunityNote: String(payload.note) } : {}),
    ...(fields.length ? { Fields: fields.map(f => ({ SchemaName: f.schemaName, Value: f.value })) } : {}),
  }

  const requestBody = { LeadDetails: leadDetails, Opportunity: opportunity }
  // Deliberately does NOT throw on a Status:1 (logical failure) response -- LeadSquared
  // still returns a real body in that case (ExceptionMessage/ExceptionType/RequestId etc),
  // and the caller needs that FULL raw response to both show the user and persist to the
  // activity log ("most important is lsq response on our activity" -- an explicit ask).
  // Only a genuine transport/HTTP failure (leadsquaredPost itself throwing) propagates as
  // a real exception here. The caller classifies success/duplicate/failed off data.Status/
  // data.ConflictedOpportunityId itself.
  const data = await leadsquaredPost('/v2/OpportunityManagement.svc/Capture', creds, requestBody)
  return { requestBody, data }
}

// Update an Opportunity (apidocs.leadsquared.com/update-an-opportunity/) -- a genuinely
// different endpoint from Capture, and the correct one for "I already know which Opportunity
// this is, just fix its fields" (e.g. correcting a misattributed campaign) rather than
// Capture's "find/create a lead, then let LeadSquared's own duplicate-detection decide
// whether this becomes a new Opportunity or updates an existing one for that lead" model.
// Real user feedback 2026-08-27: "we would want to update everything on opportunity level
// but we're doing this on prospect id not opportunity id" -- correct, and neither Capture nor
// Add-Opportunities-in-Bulk supports targeting a specific OpportunityId at all (both are
// lead-attribute-matched only, per LeadSquared's own docs -- confirmed by reading both specs
// directly, not assumed). This endpoint takes ProspectOpportunityId straight in the body: no
// lead matching, no duplicate-detection, no OverwriteFields/UpdateEmptyFields concept at all
// -- it always just updates whichever fields are passed, nothing else touched. Response shape
// is ALSO genuinely different from Capture's (a string Status:"Success" + Message:{Id} on
// success, not the numeric Status 0/1/2 -- confirmed from the documented sample response), so
// callers must not reuse Capture's status-classification logic against this.
async function updateLeadSquaredOpportunity(creds, payload) {
  const opportunityId = String((payload && payload.opportunityId) || '').trim()
  if (!opportunityId) throw new Error('The real Opportunity ID is required.')
  const fields = Array.isArray(payload && payload.fields)
    ? payload.fields.filter(f => f && f.schemaName && String(f.value == null ? '' : f.value).trim() !== '')
    : []
  const requestBody = {
    ProspectOpportunityId: opportunityId,
    ...(payload && payload.note ? { OpportunityNote: String(payload.note) } : {}),
    ...(fields.length ? { Fields: fields.map(f => ({ SchemaName: f.schemaName, Value: f.value })) } : {}),
  }
  const data = await leadsquaredPost('/v2/OpportunityManagement.svc/Update', creds, requestBody)
  return { requestBody, data }
}

// ── LeadSquared Async API (apidocs.leadsquared.com/async-api/) ──────────────────────
// A genuinely different host + auth shape from the sync API above: region-specific
// async host, an x-api-key header, accessKey/secretKey still in the query string. Built
// specifically to fix a real, repeated failure -- the bulk-import loop used to run
// entirely in the browser tab, waiting on the FULL synchronous Update call per row.
// Closing the laptop or letting the screen lock mid-run killed it, twice, with whatever
// row it was on left as the last one that ran. Async flips this: submitting a row just
// queues it (near-instant), and LeadSquared's own Async layer retries it up to 10 times
// over 3 hours entirely on THEIR servers -- once a row is submitted, the browser closing
// genuinely doesn't matter anymore, because nothing on our side is still waiting on it.
//
// NOT unlimited despite the general Async docs page's "free from rate limits" framing --
// this specific endpoint's own docs list a real ceiling: 429 after 25 calls in 5 seconds
// (5/sec). Paced under that in the bulk-submit dispatch below, not here.
//
// Credentials: reuses LEADSQUARED_ACCESS_KEY/SECRET_KEY (same LeadSquared account, same
// keys) plus two NEW Vercel env vars -- LEADSQUARED_ASYNC_HOST and
// LEADSQUARED_ASYNC_API_KEY -- obtained by a human enabling Async API in LeadSquared's
// own UI (My Profile > Settings > API and Webhooks > Async API > toggle "Enable Async
// API" to Yes), which then displays both. No default host: unlike the sync API's host,
// which was already confirmed for this account, the async host is a genuinely separate
// per-account setting with no fallback to guess at.
function leadsquaredAsyncCreds() {
  const accessKey = process.env.LEADSQUARED_ACCESS_KEY
  const secretKey = process.env.LEADSQUARED_SECRET_KEY
  const host = process.env.LEADSQUARED_ASYNC_HOST
  const apiKey = process.env.LEADSQUARED_ASYNC_API_KEY
  return { accessKey, secretKey, host, apiKey }
}
async function leadsquaredAsyncRequest(method, path, creds, body) {
  const qs = new URLSearchParams({ accessKey: creds.accessKey, secretKey: creds.secretKey })
  const url = creds.host.replace(/\/$/, '') + path + '?' + qs.toString()
  const r = await fetch(url, method === 'GET' ? { headers: { 'x-api-key': creds.apiKey } } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': creds.apiKey },
    body: JSON.stringify(body),
  })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  if (!r.ok) {
    const msg = (data && (data.ExceptionMessage || data.Message)) || (typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 300))
    throw new Error(`LeadSquared Async ${r.status}: ${msg}`)
  }
  return data
}

// Same field-building rules as updateLeadSquaredOpportunity (direct-by-Id, no lead
// matching) -- posts to the async host's /opportunity/update instead of the sync
// /v2/OpportunityManagement.svc/Update. Response shape is a QUEUED ACCEPTANCE, not a
// result: {Status, RequestID}, genuinely different from the sync endpoint's
// {Status:"Success", Message:{Id}} -- the RequestID is what the Status API needs later
// to find out what actually happened.
async function updateLeadSquaredOpportunityAsync(creds, payload) {
  const opportunityId = String((payload && payload.opportunityId) || '').trim()
  if (!opportunityId) throw new Error('The real Opportunity ID is required.')
  const fields = Array.isArray(payload && payload.fields)
    ? payload.fields.filter(f => f && f.schemaName && String(f.value == null ? '' : f.value).trim() !== '')
    : []
  const requestBody = {
    ProspectOpportunityId: opportunityId,
    ...(payload && payload.note ? { OpportunityNote: String(payload.note) } : {}),
    ...(fields.length ? { Fields: fields.map(f => ({ SchemaName: f.schemaName, Value: f.value })) } : {}),
  }
  const data = await leadsquaredAsyncRequest('POST', '/opportunity/update', creds, requestBody)
  return { requestBody, data }
}

// The Status API doesn't take accessKey/secretKey at all (per LeadSquared's own docs) --
// only x-api-key + RequestID. Response: {RequestID, TaskStatus:{TaskType, Status:
// 'In-Queue'|'FAILURE'|'ERROR'|'Success', StatusReason, ...}}.
async function getLeadSquaredOpportunityAsyncStatus(creds, requestId) {
  const url = creds.host.replace(/\/$/, '') + '/opportunity/update/status?' + new URLSearchParams({ RequestID: requestId }).toString()
  const r = await fetch(url, { headers: { 'x-api-key': creds.apiKey } })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  if (!r.ok) {
    const msg = (data && (data.ExceptionMessage || data.Message)) || (typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 300))
    throw new Error(`LeadSquared Async Status ${r.status}: ${msg}`)
  }
  return data
}

// Audit log for Create Opportunity -- one row per actual Capture-Opportunities call
// (single-form submit OR a single row of a bulk import; bulk rows share a batch_label so
// they can be grouped in the History view without forcing it). Own table, own dispatch
// modes, gated on 'leadsquared' (not 'team_mapping') -- see the setup SQL's own comment for
// why this isn't just reusing team_mapping_activity. Table: leadsquared_opportunity_activity
// (supabase/sql/leadsquared_opportunity_activity_setup.sql).
async function logOpportunityActivity(fields, me) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const payload = {
    batch_label: fields.batch_label || null,
    batch_id: fields.batch_id || null,
    search_by_attr: fields.search_by_attr,
    target_value: fields.target_value,
    prospect_id: fields.prospect_id || null,
    event_code: fields.event_code || null,
    overwrite_fields: !!fields.overwrite_fields,
    status: fields.status,
    request_id: fields.request_id || null,
    created_opportunity_id: fields.created_opportunity_id || null,
    conflicted_opportunity_id: fields.conflicted_opportunity_id || null,
    exception_message: fields.exception_message || null,
    request_json: fields.request_json || null,
    response_json: fields.response_json || null,
    created_by: (me && me.email) || null,
  }
  const r = await supabaseAdmin('leadsquared_opportunity_activity', {
    method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(payload),
  })
  if (!r.ok) throw new Error('Could not write opportunity activity row: ' + (await r.text()).slice(0, 300))
  const saved = await r.json()
  return Array.isArray(saved) ? saved[0] : saved
}
// Was a flat `limit=200` -- silently dropped everything past the 200 most recent rows,
// which a single 1000-row bulk import blows through on its own (confirmed live 2026-08-29:
// a real 1000-row run left 800 of its own rows permanently invisible in History, with
// nothing on screen saying anything was missing). PostgREST caps a single response at
// 1000 rows no matter what `limit=` asks for (the same lesson this file already learned
// for overall_bq_daily/leverage_careers_daily/team_mapping_ls_detail_cache), so this pages
// through in batches of 1000 up to a bounded ceiling -- comfortably past any single bulk
// run -- rather than trusting one request. `count=exact` on the first page also captures
// the real total row count so the frontend can say honestly whether there's still more
// beyond the ceiling, instead of a silent cap.
const OPP_ACTIVITY_MAX_ROWS = 5000
// Count-only query: Range:0-0 asks for a single row, but the real total for
// the WHOLE filtered set (not just what's returned) still comes back on the
// Content-Range header -- same trick the `total` above already relies on.
// This is what makes it possible to report an honest Total/Success/Duplicate/
// Failed even once the 5,000-row display cap has been hit -- those counts are
// NOT derived from the (possibly truncated) `rows` array.
async function countOpportunityActivity(supabaseAdmin, statusFilter, extraFilter) {
  let qs = statusFilter ? '&status=eq.' + statusFilter : ''
  if (extraFilter) qs += '&' + extraFilter
  const r = await supabaseAdmin('leadsquared_opportunity_activity?select=id' + qs, {
    headers: { Range: '0-0', Prefer: 'count=exact' },
  })
  if (!r.ok) return null
  const cr = r.headers.get('content-range') || ''
  const n = parseInt(cr.split('/')[1] || '', 10)
  return Number.isFinite(n) ? n : null
}
// Enumerates EVERY bulk-import batch ever run, independent of the 5,000-row
// display cap on listOpportunityActivity()'s row list -- confirmed live
// 2026-09-02 that a batch old enough (or a big-enough newer batch) pushes
// older ones out of that list ENTIRELY, with no way to see they ever
// happened. Two passes: (1) a narrow scan (batch_id/batch_label/created_at
// only -- no full row payload) across every batch-tagged row, paged past the
// 1000-row PostgREST ceiling, just to find every distinct batch and its date
// range; (2) 4 cheap count-only queries per batch (same Range:0-0 trick as
// countOpportunityActivity, filtered to that one batch) run in parallel, for
// its real total/success/duplicate/failed -- these stay exact regardless of
// the batch's age or the row-list cap. Keys on batch_id (a real random id)
// when present, falling back to batch_label for older rows predating that
// column -- mirrors groupOpportunityRows' own `r.batch_id || r.batch_label`
// grouping on the frontend, so the two never disagree about what a "batch" is.
async function listOpportunityBatches() {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const scan = new Map()
  for (let offset = 0; ; offset += 1000) {
    const r = await supabaseAdmin(
      'leadsquared_opportunity_activity?select=batch_id,batch_label,created_at&or=(batch_id.not.is.null,batch_label.not.is.null)&order=created_at.asc',
      { headers: { Range: offset + '-' + (offset + 999) } },
    )
    if (!r.ok) {
      if (offset === 0) throw new Error('leadsquared_opportunity_activity may not exist yet -- run supabase/sql/leadsquared_opportunity_activity_setup.sql')
      break
    }
    const page = await r.json()
    if (!Array.isArray(page) || page.length === 0) break
    for (const row of page) {
      const key = row.batch_id || row.batch_label
      if (!key) continue
      const cur = scan.get(key)
      if (!cur) scan.set(key, { key, keyType: row.batch_id ? 'batch_id' : 'batch_label', label: row.batch_label || row.batch_id, first: row.created_at, last: row.created_at })
      else cur.last = row.created_at
    }
    if (page.length < 1000) break
    if (scan.size > 500) break // sanity ceiling -- a real account will never have hundreds of distinct bulk batches
  }

  const entries = [...scan.values()]
  const batches = await Promise.all(entries.map(async e => {
    const filter = (e.keyType === 'batch_id' ? 'batch_id=eq.' : 'batch_label=eq.') + encodeURIComponent(e.key)
    const [total, success, duplicate, failed, pending] = await Promise.all([
      countOpportunityActivity(supabaseAdmin, null, filter),
      countOpportunityActivity(supabaseAdmin, 'success', filter),
      countOpportunityActivity(supabaseAdmin, 'duplicate', filter),
      countOpportunityActivity(supabaseAdmin, 'failed', filter),
      countOpportunityActivity(supabaseAdmin, 'pending', filter),
    ])
    return { key: e.key, label: e.label, firstCreatedAt: e.first, lastCreatedAt: e.last, total, success, duplicate, failed, pending }
  }))
  batches.sort((a, b) => new Date(b.lastCreatedAt) - new Date(a.lastCreatedAt))
  return { batches }
}
async function listOpportunityActivity() {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const rows = []
  let total = null
  for (let offset = 0; offset < OPP_ACTIVITY_MAX_ROWS; offset += 1000) {
    const r = await supabaseAdmin('leadsquared_opportunity_activity?select=*&order=created_at.desc', {
      headers: { Range: offset + '-' + (offset + 999), ...(offset === 0 ? { Prefer: 'count=exact' } : {}) },
    })
    if (!r.ok) {
      if (offset === 0) throw new Error('leadsquared_opportunity_activity may not exist yet -- run supabase/sql/leadsquared_opportunity_activity_setup.sql')
      break
    }
    if (offset === 0) {
      const cr = r.headers.get('content-range') || ''
      total = parseInt(cr.split('/')[1] || '', 10)
      if (!Number.isFinite(total)) total = null
    }
    const page = await r.json()
    if (!Array.isArray(page) || page.length === 0) break
    rows.push(...page)
    if (page.length < 1000) break
  }
  const truncated = total != null && total > rows.length
  // Only worth the 3 extra round-trips when the display list is actually
  // truncated -- otherwise `rows` already IS the complete set and the
  // frontend's own client-side filter/count is exact.
  let counts = null
  if (truncated) {
    const [success, duplicate, failed, pending] = await Promise.all([
      countOpportunityActivity(supabaseAdmin, 'success'),
      countOpportunityActivity(supabaseAdmin, 'duplicate'),
      countOpportunityActivity(supabaseAdmin, 'failed'),
      countOpportunityActivity(supabaseAdmin, 'pending'),
    ])
    counts = { total, success, duplicate, failed, pending }
  }
  return { rows, total, truncated, counts }
}

// Powers the "Centre Name" field in Team Mapping's manual-mapping modal --
// was a free-text input (real risk: "Delhi", "delhi", "Delhi Centre" all mean
// the same real place to a human but are 3 different strings to any grouping
// later). LeadSquared already HAS a real list of centres -- the Field Schema
// page (Lead Qualification tab) already shows it as "Offline Centre Name"
// (mx_Custom_25) on the University Admission Opportunity type, a
// SearchableDropdown whose real option list is already fetched by
// fetchLeadSquaredOpportunitySchema (reused here, not re-fetched -- same
// cached call). Matched by schemaName first (the stable identifier), falling
// back to displayName in case a future account renumbers custom fields.
async function fetchTeamCentreOptions(creds) {
  const schema = await fetchLeadSquaredOpportunitySchema(creds, { code: 12003 })
  const field = schema.fields.find(f => f.schemaName === 'mx_Custom_25')
    || schema.fields.find(f => (f.displayName || '').trim().toLowerCase() === 'offline centre name')
  return { options: (field && field.inlineOptions) || [] }
}

// LeadSquared serializes dates as the old ASP.NET "/Date(epochMs+tzOffset)/" format --
// confirmed live, e.g. "/Date(1785350199000+0000)/". Extracts the epoch and returns an
// ISO string, or null if the value doesn't match (blank/absent dates included).
function parseDotNetDate(v) {
  if (!v || typeof v !== 'string') return null
  const m = v.match(/\/Date\((-?\d+)/)
  return m ? new Date(Number(m[1])).toISOString() : null
}

let _lsqLeadMetaCache = null
// LeadsMetaData.Get -- the Lead-side sibling of GetActivitySetting/GetOpportunityTypeMetadata,
// and genuinely richer than either: confirmed live that every one of this account's 403 lead
// fields carries real CreatedOn/CreatedByName/ModifiedOn/ModifiedByName (unlike Activity/
// Opportunity fields, which have none of this at the schema level -- see the comment on
// fetchLeadSquaredActivitySchema). Dropdown-family fields (132 of 136 checked) carry their
// values directly in `Options[]`, no separate lookup call needed. `excludeOptionSets=1` is
// deliberately NOT passed -- this account's Options payload is small enough that fetching it
// unconditionally is simpler and avoids a second round-trip for fields that turn out to be
// dropdowns.
async function fetchLeadSquaredLeadMeta(creds, bypassCache) {
  if (!bypassCache && _lsqLeadMetaCache) return _lsqLeadMetaCache
  const data = await leadsquaredGet('/v2/LeadManagement.svc/LeadsMetaData.Get', creds)
  _lsqLeadMetaCache = Array.isArray(data) ? data : []
  return _lsqLeadMetaCache
}

async function fetchLeadSquaredLeadSchema(creds, { refresh }) {
  const raw = await fetchLeadSquaredLeadMeta(creds, !!refresh)
  const fields = raw.map(f => ({
    schemaName: f.SchemaName, displayName: f.DisplayName || f.SchemaName,
    dataType: f.RenderTypeTextValue || f.DataType || '', isMandatory: !!f.IsMandatory,
    inlineOptions: Array.isArray(f.Options) ? f.Options.map(o => o.Value).filter(v => v != null && v !== '') : null,
    createdOn: parseDotNetDate(f.CreatedOn), createdByName: f.CreatedByName || null,
    modifiedOn: parseDotNetDate(f.ModifiedOn), modifiedByName: f.ModifiedByName || null,
  }))
  return { code: 'leads', displayName: 'Leads', fields }
}

// GetOpportunityDetails -- the single-record detail view behind the Opportunities tab's
// drill-down. Returns Fields[] with each field's real current Value (the search/list
// endpoint only returns whatever Include_CSV columns were asked for), plus the record's own
// CreatedOn/CreatedByName/ModifiedOn/ModifiedByName -- audit metadata for this ONE opportunity
// instance, distinct from (and not to be confused with) the schema-level Created/Modified
// question already answered for Opportunity Types (no such data exists at the schema level).
async function fetchLeadSquaredOpportunityDetail(creds, { opportunityId }) {
  if (!opportunityId) throw new Error('opportunityId is required')
  const data = await leadsquaredGet('/v2/OpportunityManagement.svc/GetOpportunityDetails', creds, { OpportunityId: opportunityId })
  const fields = Array.isArray(data && data.Fields)
    ? data.Fields.filter(f => f.Value != null && f.Value !== '').map(f => ({ displayName: f.DisplayName || f.SchemaName, value: f.Value }))
    : []
  // GetOpportunityDetails' own top-level CreatedOn/ModifiedOn come back in the
  // .NET /Date(epochMs+tz)/ wire format (confirmed live) -- distinct from the
  // SAME info duplicated inside Fields[] as a plain, already-formatted string,
  // which is why only the header strip (not the field list) rendered a raw
  // "/Date(...)" string before this fix. parseDotNetDate() returns null for
  // anything that isn't that format, so the `||` fallback keeps working even
  // if a future response shape sends a plain string instead.
  return {
    opportunityId, displayName: (data && data.DisplayName) || '', fields,
    createdOn: parseDotNetDate(data && data.CreatedOn) || (data && data.CreatedOn) || null,
    createdByName: (data && data.CreatedByName) || null,
    modifiedOn: parseDotNetDate(data && data.ModifiedOn) || (data && data.ModifiedOn) || null,
    modifiedByName: (data && data.ModifiedByName) || null,
  }
}

// GetActivitiesOfOpportunity -- confirmed live this needs POST (a plain GET 405s, despite the
// docs listing it as GET). Powers the same drill-down's activity trail. ActivityEvent is
// resolved to a real name via the account's own ActivityTypes.Get list (same map already used
// elsewhere) so the trail reads "Manual Lead Qualification - Futwork", not a bare numeric code.
async function fetchLeadSquaredOpportunityActivities(creds, { opportunityId }) {
  if (!opportunityId) throw new Error('opportunityId is required')
  const [data, types] = await Promise.all([
    leadsquaredPost('/v2/OpportunityManagement.svc/GetActivitiesOfOpportunity', creds, {}, { OpportunityId: opportunityId }),
    fetchLeadSquaredActivityTypes(creds).catch(() => ({ rows: [] })),
  ])
  const nameByCode = {}
  ;(types.rows || []).forEach(t => { nameByCode[String(t.code)] = t.name })
  const rows = Array.isArray(data && data.List) ? data.List.map(r => ({
    activityType: nameByCode[String(r.ActivityEvent)] || ('Event ' + r.ActivityEvent),
    note: r.ActivityEvent_Note || null, createdOn: r.CreatedOn || null,
  })) : []
  return { opportunityId, count: (data && data.RecordCount) || rows.length, rows }
}

// UserManagement.svc/User/AdvancedSearch -- confirmed live against this account
// (2026-08-25, via a temporary diagnostic endpoint, cross-checked field-for-field
// against fetchLeadSquaredUserDetail's own known-good per-user values for real
// sampled users -- exact match on PhoneMain, TeamId, StatusCode and Groups) to be
// a genuine BULK, paginated endpoint that replaces BOTH the old Users.Get call
// AND almost all of the old per-user User/Retrieve/ByUserId loop below in one
// shot. This directly answers "why does Team/Phone/Manager load slower than
// Name/Email/Role/Groups, and can it come from one place": it can, for
// everything except Virtual DID (a genuinely unavailable custom field here --
// see fetchLeadSquaredUserDetails' own comment for the one thing still per-user).
// This account's own real quirks, worth remembering if this ever needs touching:
//  - PageSize is hard-capped at 1000 ("PageSize can't be greater than 1000"),
//    contrary to the public docs saying no maximum is specified -- LSQ_PAGE_SIZE
//    already equals this, so fetchAllPages' existing multi-page logic just works.
//  - Naming ManagerName OR TeamName explicitly in Include_CSV 500s with "User
//    search has some invalid Attributes" -- but ManagerName rides along for free
//    whenever ManagerUserId is requested, so it's simply never named below.
//    TeamName has no such free ride and isn't returned by this endpoint under
//    ANY column name (confirmed: its "Team" field stays null even when TeamId is
//    populated) -- resolved separately via resolveTeamNames, since the account
//    has only a small, bounded number of distinct teams, not one per person.
//  - Groups comes back as a comma-joined STRING ("A,B,C"), not an array like
//    Users.Get's MemberOfGroups -- split before use.
//  - StatusCode is a STRING ("0"/"1") here, not a number like Users.Get, but the
//    same convention (0 = Active) -- confirmed against a real inactive + a real
//    active user via the existing roster.
//  - isPhoneCallAgent/tag aren't exposed by this endpoint and default to
//    false/null below -- confirmed via grep that neither is actually read
//    anywhere downstream, so this isn't a real regression.
async function fetchLeadSquaredTeamUsers(creds) {
  const ADVANCED_SEARCH_COLUMNS = 'UserId,FirstName,LastName,EmailAddress,Role,StatusCode,PhoneMain,TeamId,ManagerUserId,Groups'
  const fetchPage = (pageIndex, pageSize) => leadsquaredPost('/v2/UserManagement.svc/User/AdvancedSearch', creds, {
    Columns: { Include_CSV: ADVANCED_SEARCH_COLUMNS },
    GroupConditions: [{ Condition: [{ LookupName: 'EmailAddress', Operator: 'lik', LookupValue: '@', ConditionOperator: null }], GroupOperator: null }],
    GroupOperator: null,
    Paging: { PageIndex: pageIndex, PageSize: pageSize },
  }).then(data => Array.isArray(data?.Users) ? data.Users : [])
  // Generous headroom over the ~3,400 real headcount (8,000 users) -- same
  // "cap sized to real volume, not unbounded" reasoning as every other
  // fetchAllPages caller in this file.
  const { rows } = await fetchAllPages(fetchPage, 8)

  const byId = {}
  rows.forEach(u => { byId[u.UserId] = { name: [u.FirstName, u.LastName].filter(Boolean).join(' ').trim() || u.EmailAddress || u.UserId, email: u.EmailAddress || null } })

  const teamIds = Array.from(new Set(rows.map(u => u.TeamId).filter(Boolean)))
  const teamNames = await resolveTeamNames(creds, rows, teamIds)

  return rows.map(u => {
    const mgr = u.ManagerUserId && byId[u.ManagerUserId]
    return {
      id: u.UserId,
      name: byId[u.UserId]?.name || u.UserId,
      email: u.EmailAddress || null,
      role: u.Role || null,
      status: String(u.StatusCode) === '0' ? 'Active' : 'Inactive',
      groups: typeof u.Groups === 'string' && u.Groups ? u.Groups.split(',').map(s => s.trim()).filter(Boolean) : [],
      isPhoneCallAgent: false,
      tag: null,
      // The fields the old page-scoped detail fetch used to be the only source
      // for -- now populated for the WHOLE roster in the same bulk call.
      phoneMain: u.PhoneMain || null,
      managerUserId: u.ManagerUserId || null,
      managerName: u.ManagerName || null,
      managerEmail: (mgr && mgr.email) || null,
      teamId: u.TeamId || null,
      teamName: (u.TeamId && teamNames[u.TeamId]) || null,
    }
  })
}

// Same endpoint/request shape as fetchLeadSquaredTeamUsers above, narrowed to one
// exact email via Operator:'eq' (proven live elsewhere in this file, see the
// RowCondition usage a few hundred lines up) instead of paging the whole ~3,400-user
// roster for a single lookup. PageSize small since an email should resolve to at
// most one account.
async function findLeadSquaredUserByEmail(creds, email) {
  const data = await leadsquaredPost('/v2/UserManagement.svc/User/AdvancedSearch', creds, {
    Columns: { Include_CSV: 'UserId,FirstName,LastName,EmailAddress,StatusCode' },
    GroupConditions: [{ Condition: [{ LookupName: 'EmailAddress', Operator: 'eq', LookupValue: email, ConditionOperator: null }], GroupOperator: null }],
    GroupOperator: null,
    Paging: { PageIndex: 1, PageSize: 5 },
  })
  const u = (Array.isArray(data?.Users) ? data.Users : [])[0]
  if (!u) return null
  return { id: u.UserId, name: [u.FirstName, u.LastName].filter(Boolean).join(' ').trim() || u.EmailAddress || email, email: u.EmailAddress || email, active: String(u.StatusCode) === '0' }
}

// TeamId has no name attached anywhere in User/AdvancedSearch's response (see
// the comment above) -- but this account only has a small, bounded number of
// distinct teams (in the tens, not the thousands), so rather than a per-PERSON
// call this resolves it via one per-TEAM call: pick any one member already seen
// with that TeamId and ask the known-good per-user endpoint for ITS TeamName.
// Cached in-memory per cold start (teams essentially never change), same
// pattern as _lsqUsersCache above.
let _teamNameCache = {}
async function resolveTeamNames(creds, rows, teamIds) {
  // Retried, not just tried once: a team whose FIRST member found happens to be
  // inactive (confirmed live -- fetchLeadSquaredUserDetail/ByUserId can return
  // null for an inactive user even though AdvancedSearch lists them fine) would
  // otherwise get permanently cached as "resolved to null" and never retried,
  // which is exactly why the first version of this only resolved 442 of 3,397
  // people's teams. Tries up to 5 candidates per unresolved team, active users
  // first, and only gives up once genuinely exhausted.
  const missing = teamIds.filter(id => _teamNameCache[id] == null)
  if (missing.length) {
    await Promise.all(missing.map(async id => {
      const candidates = rows.filter(u => u.TeamId === id)
      const ordered = [...candidates.filter(u => String(u.StatusCode) === '0'), ...candidates.filter(u => String(u.StatusCode) !== '0')]
      for (const cand of ordered.slice(0, 5)) {
        const d = await fetchLeadSquaredUserDetail(creds, cand.UserId).catch(() => null)
        if (d && d.TeamName) { _teamNameCache[id] = d.TeamName; return }
      }
      if (_teamNameCache[id] == null) _teamNameCache[id] = null
    }))
  }
  return _teamNameCache
}

// PermissionTemplate.svc/Retrieve -- confirmed via LeadSquared's own docs
// (apidocs.leadsquared.com/retrieve-permission-template/) 2026-08-25, not yet
// live-tested against this account. PageSize 200 in one call: this account's
// template list is a small, bounded set (tens, not thousands), same "generous
// headroom, single call" reasoning as the team-name resolution above.
async function fetchLeadSquaredPermissionTemplates(creds) {
  const data = await leadsquaredPost('/v2/PermissionTemplate.svc/Retrieve', creds, {
    Parameter: {},
    Paging: { PageIndex: 1, PageSize: 200 },
  })
  const list = (data && data.List) || []
  return list.map(t => ({ id: t.Id, name: t.Name, description: t.Description || null }))
}

// UserManagement.svc/User/Create -- confirmed via LeadSquared's own docs
// (apidocs.leadsquared.com/create-a-user/) 2026-08-25. NOT yet live-tested
// against this account -- every LeadSquared endpoint touched this session has
// had at least one real gap vs its documented shape (wrong page-size caps,
// column names that 500 despite being valid response fields), so the first
// few real creates through this are the actual verification, not this
// comment. Permission templates cannot be assigned at creation time
// (confirmed via apidocs.leadsquared.com/apply-permission-templates/) -- it's
// always a second call, PermissionTemplate.svc/Apply, fired here right after
// Create succeeds so the two read as one action from Quantum's side. A
// template failure does NOT undo the user creation (the person still exists,
// just without the template) -- surfaced back to the caller as
// templateError, not thrown, since silently deleting a just-created user over
// a second, unrelated call failing would be worse than leaving it half-done
// and visible.
async function createLeadSquaredUser(creds, fields) {
  const body = {
    FirstName: fields.firstName,
    LastName: fields.lastName || '',
    EmailAddress: fields.email,
    Role: fields.role || 'Sales_User',
  }
  if (fields.teamId) body.TeamId = fields.teamId
  if (fields.managerUserId) body.ManagerUserId = fields.managerUserId
  if (fields.phone) body.AssociatedPhoneNumbers = fields.phone
  // mx_Custom_2 is confirmed (via User/Retrieve/ByUserId, see
  // fetchLeadSquaredUserDetails above) as this account's real Virtual DID
  // field -- UNVERIFIED whether Create's CustomFields accepts that same raw
  // name rather than a different display SchemaName. Best-effort: if it
  // doesn't stick, Virtual DID can still be set the normal way afterward.
  if (fields.virtualDid) body.CustomFields = { mx_Custom_2: fields.virtualDid }
  if (fields.password) body.Password = fields.password

  const data = await leadsquaredPost('/v2/UserManagement.svc/User/Create', creds, body)
  const newId = data && data.Status === 'Success' && data.Message && data.Message.Id
  if (!newId) {
    const msg = (data && data.Message && (data.Message.Message || JSON.stringify(data.Message))) || (data && data.Status) || 'User creation failed'
    throw new Error(String(msg))
  }

  let templateApplied = false, templateError = null
  if (fields.permissionTemplateId) {
    try {
      await leadsquaredPost('/v2/PermissionTemplate.svc/Apply', creds, { Id: fields.permissionTemplateId, UserIds: [newId] })
      templateApplied = true
    } catch (e) {
      templateError = String((e && e.message) || e)
    }
  }
  return { id: newId, templateApplied, templateError }
}

// Sales Groups have no dedicated API resource on this account (see the comment
// above) -- the only place group membership appears at all is each user's own
// MemberOfGroups array, so the group list/roster is reconstructed by aggregating
// that across every user instead of fetched directly. Confirmed live this
// reproduces the exact group COUNT LeadSquared's own Manage > Sales Groups screen
// shows ("60 of 80 available sales groups" == 60 distinct group names found this
// way), so it's a faithful reconstruction of membership, not an approximation --
// though per-group metadata that screen also shows (Managers, Modified On) has no
// live-API source at all and isn't reproduced here.
function aggregateTeamGroups(users) {
  const byGroup = {}
  users.forEach(u => {
    ;(u.groups || []).forEach(g => {
      if (!byGroup[g]) byGroup[g] = { name: g, memberCount: 0, members: [] }
      byGroup[g].memberCount++
      byGroup[g].members.push({ id: u.id, name: u.name, email: u.email, status: u.status })
    })
  })
  return Object.values(byGroup).sort((a, b) => b.memberCount - a.memberCount)
}

// The manual, human-entered fields laid over the live roster above -- see
// supabase/sql/team_mapping_setup.sql for the full field list and the lifecycle
// rule this enforces: a manual row whose ls_email is no longer in the live
// LeadSquared roster is deleted right here, as a side effect of the normal
// real-time page load, rather than a separate cron job. The manual table is
// small (bounded by how many people someone has actually annotated) while the
// live roster is large (3,380+), so this fetches the whole manual table once and
// only issues a DELETE for the (typically empty) stale subset -- never a query
// sized to the full roster.
async function fetchTeamUsersMerged(creds) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const users = await fetchLeadSquaredTeamUsers(creds)
  const liveEmails = new Set(users.map(u => (u.email || '').toLowerCase()).filter(Boolean))

  const manualRes = await supabaseAdmin('team_mapping_manual?select=*')
  const manualRows = manualRes.ok ? await manualRes.json() : []

  const staleRows = manualRows.filter(r => r.ls_email && !liveEmails.has(String(r.ls_email).toLowerCase()))
  if (staleRows.length) {
    const filter = 'ls_email=in.(' + staleRows.map(r => `"${String(r.ls_email).replace(/"/g, '')}"`).join(',') + ')'
    await supabaseAdmin('team_mapping_manual?' + filter, { method: 'DELETE' }).catch(() => {})
    // Logged as 'system' -- nobody clicked anything, this is the automatic
    // lifecycle rule (a LeadSquared user disappeared, their manual notes go
    // with them) firing as a side effect of this same page load. Each row's
    // full prior values are snapshotted exactly like a manual delete, so it
    // can be restored the same way if the removal turns out to be wrong (e.g.
    // a name change in LeadSquared that looked like a departure).
    await Promise.all(staleRows.map(row => logTeamActivity({
      type: 'delete', label: row.ls_email, target_email: row.ls_email,
      detail: JSON.stringify({ snapshot: row, reason: 'left_leadsquared' }),
      status: 'done', total: 1, done: 1,
    }, { email: 'system (left LeadSquared)' }).catch(() => {})))
  }

  const manualByEmail = {}
  manualRows.forEach(r => { if (r.ls_email && liveEmails.has(String(r.ls_email).toLowerCase())) manualByEmail[String(r.ls_email).toLowerCase()] = r })

  const merged = users.map(u => ({ ...u, manual: (u.email && manualByEmail[u.email.toLowerCase()]) || null }))
  return { rows: merged, count: merged.length, staleManualDropped: staleRows.length }
}

// User/Retrieve/ByUserId -- found via LeadSquared's own public API docs
// (apidocs.leadsquared.com/get-user-by-id), NOT discoverable by guessing REST
// naming conventions off Users.Get the way every other candidate path tried
// earlier was ("Users/Retrieve/ByIds" -- plural, wrong resource name -- 404s;
// this is singular "User", singular "ByUserId"). Unlike Users.Get, this DOES
// return real phone numbers, custom fields, and the reporting-manager
// relationship -- confirmed live against 4 real accounts here, cross-checked
// field-for-field against the "Akash - Squad Mapping" sheet's own Phone
// Number / Virtual DID / LS Manager Name columns, all matching exactly
// (including a genuinely blank Virtual DID matching a genuinely absent
// mx_Custom_2). So PhoneMain / mx_Custom_2 / ManagerName are now live data,
// not manual fields -- see fetchLeadSquaredUserDetails below. Designation/
// Department/Sales Regions/Skills still didn't appear in any of the 4 test
// accounts, but those were also blank in LeadSquared's own UI for all 4, so
// whether this endpoint can return them for an account where they're actually
// filled in is still unconfirmed -- worth re-checking against a real example.
// This is a PER-USER call (LeadSquared has no bulk "by many ids" variant, and
// ReportingHierarchy/RetrieveAllReportingUsers only returns bare ids, not this
// richer shape) -- see fetchLeadSquaredUserDetails' own comment for how the
// frontend paces this to avoid the account-wide rate limit this app has hit
// before on other integrations.
async function fetchLeadSquaredUserDetail(creds, userId) {
  const data = await leadsquaredGet('/v2/UserManagement.svc/User/Retrieve/ByUserId', creds, { userId })
  return (Array.isArray(data) ? data[0] : data) || null
}

// Fetches detail for a small batch of ids in parallel (capped at 60 -- one
// Team Mapping table page's worth, never the whole 3,380-user roster in one
// call) and resolves each ManagerUserId to the manager's own email against
// `byId`, a map already built from the one bulk Users.Get roster fetch this
// same request already needed for team_users -- no extra LeadSquared call for
// that resolution.
async function fetchLeadSquaredUserDetails(creds, ids, byId) {
  const capped = (ids || []).slice(0, 60)
  const results = await Promise.all(capped.map(id =>
    fetchLeadSquaredUserDetail(creds, id).catch(() => null)
  ))
  return capped.map((id, i) => {
    const d = results[i]
    if (!d) return { id, phoneMain: null, airtelNumber: null, managerName: null, managerEmail: null, teamId: null, teamName: null }
    const mgr = d.ManagerUserId && byId[d.ManagerUserId]
    return {
      id,
      phoneMain: d.PhoneMain || null,
      // mx_Custom_2 has no human label from this endpoint (LeadSquared's admin
      // UI shows it as "DID Number") -- matched by VALUE against the sheet's
      // Virtual DID column across 4 real users, not by any documented name,
      // so this is fragile if this account's custom-field numbering ever
      // changes. Worth re-verifying if Virtual DIDs ever look wrong here.
      airtelNumber: d.mx_Custom_2 || null,
      managerName: d.ManagerName || null,
      managerEmail: (mgr && mgr.email) || null,
      // This endpoint's own TeamId/TeamName -- the same "Team" shown on the
      // Work Details tab in LeadSquared's own Edit User screen (e.g.
      // "University Admission Opportunity"). Confirmed live across 4 real
      // users with distinct real team names ("University Admission
      // Opportunity", "Online TATA Team", "Loan"), so unlike Virtual DID
      // above this one has a documented, literal field name -- no
      // value-matching guesswork.
      teamId: d.TeamId || null,
      teamName: d.TeamName || null,
    }
  })
}

// employment_status was dropped -- it duplicated the live LeadSquared Status
// (Active/Inactive) already shown for every row. ls_manager_name/email and
// phone_number/airtel_number were ALSO dropped from the manual set for the
// reason above -- they're live now via fetchLeadSquaredUserDetails. tier was
// renamed to role: a business-side designation (ASM/Consultant/Manager/...),
// distinct from LeadSquared's own coarse Role (Sales_User/Administrator/...)
// which the frontend now labels "LS Role" to avoid the two being confused.
// 'level' was retired 2026-08 (no longer editable, no longer a column) -- left
// OUT of this whitelist on purpose so a save/restore never touches that column
// again, but the Supabase column itself isn't dropped and existing values for
// people who already had one stay exactly as they are, just no longer shown
// or writable from here.
const TEAM_MANUAL_FIELDS = ['asm_sm', 'asm_sm_email', 'ssm', 'ssm_email', 'role', 'country', 'centre_name']

// Fetches the current row (if any) for one email -- used before every save/
// delete to compute a before/after diff, and before a restore to know what
// "current" looks like (not strictly needed there, but keeps the code path
// uniform).
async function fetchOneTeamManual(supabaseAdmin, email) {
  const r = await supabaseAdmin('team_mapping_manual?ls_email=eq.' + encodeURIComponent(email) + '&select=*')
  if (!r.ok) return null
  const rows = await r.json()
  return rows[0] || null
}

// { field: { from, to } } for every field that actually changed -- fields with
// no change are omitted so the History page's diff view only ever shows what
// really moved, not a wall of identical before/after pairs.
function diffTeamManualFields(existing, incoming) {
  const changes = {}
  TEAM_MANUAL_FIELDS.forEach(f => {
    const from = (existing && existing[f]) || null
    const to = (incoming && incoming[f]) || null
    if (from !== to) changes[f] = { from, to }
  })
  return changes
}

async function saveTeamManual(body, me, creds) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const email = String((body && body.ls_email) || '').trim().toLowerCase()
  if (!email) throw new Error('ls_email is required')
  const existing = await fetchOneTeamManual(supabaseAdmin, email)
  const payload = { ls_email: email, updated_by: me.email || null, updated_at: new Date().toISOString() }
  TEAM_MANUAL_FIELDS.forEach(f => { payload[f] = (body && body[f]) || null })
  const r = await supabaseAdmin('team_mapping_manual', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(payload),
  })
  if (!r.ok) throw new Error('Save failed: ' + (await r.text()).slice(0, 300))
  const saved = await r.json()
  const row = Array.isArray(saved) ? saved[0] : saved

  // Bulk-import rows save through this exact same function, one call per
  // person -- skipActivityLog keeps a 285-row import from writing 285 extra
  // per-person 'edit' entries on top of the ONE aggregate 'import' progress
  // row runImportInBackground already logs (and firing 285 individual
  // connector notifications would be worse -- see notifyTeamMappingConnectors
  // being called from updateTeamActivity instead, once, when that aggregate
  // row finishes). A manual Save from the Edit modal, a bulk-edit row, or a
  // restore always logs+notifies, since there each save IS the whole action a
  // person should be able to see, be notified about, and undo.
  if (!(body && body.skipActivityLog)) {
    const changes = diffTeamManualFields(existing, payload)
    if (Object.keys(changes).length) {
      const kind = (body && body.activityType) || 'edit'
      const label = (body && body.ls_name) || email
      // label prefers a human name if the caller passed one (the roster
      // already has it client-side); falls back to the email.
      await logTeamActivity({
        type: kind,
        label,
        target_email: email,
        detail: JSON.stringify({ changes, isNew: !existing }),
        status: 'done', total: 1, done: 1,
      }, me).catch(() => {})
      await notifyTeamMappingConnectors({ kind, label, target_email: email, by: me.email, changes }, creds).catch(() => {})
    }
  }
  return row
}

async function deleteTeamManual(email, me, creds) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const e = String(email || '').trim().toLowerCase()
  if (!e) throw new Error('ls_email is required')
  const existing = await fetchOneTeamManual(supabaseAdmin, e)
  const r = await supabaseAdmin('team_mapping_manual?ls_email=eq.' + encodeURIComponent(e), { method: 'DELETE' })
  if (!r.ok) throw new Error('Delete failed: ' + (await r.text()).slice(0, 300))
  if (existing) {
    // Snapshotting the FULL row (not just a diff, since everything is being
    // removed) is what makes "restore" possible later -- team_manual_restore
    // reads this exact snapshot back.
    await logTeamActivity({
      type: 'delete', label: e, target_email: e,
      detail: JSON.stringify({ snapshot: existing }),
      status: 'done', total: 1, done: 1,
    }, me).catch(() => {})
    await notifyTeamMappingConnectors({ kind: 'delete', label: e, target_email: e, by: me.email, snapshot: existing }, creds).catch(() => {})
  }
  return { deleted: e }
}

// Re-applies an earlier state from the activity log -- an 'edit' entry
// restores each changed field to its "from" value, a 'delete' entry restores
// the full snapshot. Goes through saveTeamManual so the restore itself is
// ALSO logged (as its own 'restore'-typed entry, diffed against whatever is
// current right now) -- a restore is a real change too, and should show up
// in the trail rather than silently rewriting history.
async function restoreTeamManual(activityId, me, creds) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const r = await supabaseAdmin('team_mapping_activity?id=eq.' + encodeURIComponent(activityId) + '&select=*')
  if (!r.ok) throw new Error('Could not load that history entry')
  const rows = await r.json()
  const activity = rows[0]
  if (!activity) throw new Error('History entry not found')
  const email = activity.target_email
  if (!email) throw new Error('This history entry has no person to restore')
  let detail
  try { detail = JSON.parse(activity.detail || '{}') } catch { detail = {} }
  const restoreValues = {}
  if (activity.type === 'delete' && detail.snapshot) {
    TEAM_MANUAL_FIELDS.forEach(f => { restoreValues[f] = detail.snapshot[f] || null })
  } else if (detail.changes) {
    TEAM_MANUAL_FIELDS.forEach(f => { restoreValues[f] = (detail.changes[f] && detail.changes[f].from) || null })
  } else {
    throw new Error('Nothing to restore from this history entry')
  }
  return saveTeamManual({ ls_email: email, ...restoreValues, activityType: 'restore' }, me, creds)
}

// ---------------------------------------------------------------------------
// Outbound connectors (supabase/sql/team_mapping_connectors_setup.sql) -- what
// makes this page usable as a real "source of team mapping" for other tools
// instead of a dead end. Four independent, individually-toggleable pushes fire
// on every real change (save/delete/restore/finished import): a webhook, a
// Slack notification, a live Google Sheet mirror, and (pull-based rather than
// push) an api_key-gated read-only export any external script can hit on its
// own schedule. Single fixed config row (id='default') -- this is page-level
// config, not per-person -- read/written admin-only via the service-role
// client, same as team_mapping_manual/team_mapping_activity.
async function getTeamConnectorsConfig() {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const r = await supabaseAdmin('team_mapping_connectors?id=eq.default&select=*')
  if (!r.ok) return null
  const rows = await r.json()
  return rows[0] || null
}

// Admin-only save -- only ever writes the fields the caller actually sent, so
// e.g. saving the webhook URL from the Webhook card can't accidentally wipe
// the Slack channel typed into a different card.
async function saveTeamConnectorsConfig(body, me) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const ALLOWED = ['webhook_enabled', 'webhook_url', 'slack_enabled', 'slack_channel', 'sheet_enabled', 'sheet_id', 'api_enabled', 'frapp_enabled']
  const patch = { id: 'default', updated_by: me.email || null, updated_at: new Date().toISOString() }
  ALLOWED.forEach(k => { if (body && Object.prototype.hasOwnProperty.call(body, k)) patch[k] = body[k] })
  const r = await supabaseAdmin('team_mapping_connectors', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(patch),
  })
  if (!r.ok) throw new Error('Save failed: ' + (await r.text()).slice(0, 300))
  const saved = await r.json()
  return Array.isArray(saved) ? saved[0] : saved
}

// A fresh random key, shown once in full to the admin who generated it (same
// as this app's Slack bot token or the BigQuery refresh token -- an internal
// automation credential meant to be copied into another tool, not a login
// password), stored in plaintext -- there's no user ever "logging in" with it
// to hash against, just a string an external request has to present verbatim.
async function regenerateTeamApiKey(me) {
  // Deliberately NOT routed through saveTeamConnectorsConfig -- api_key is
  // excluded from that function's ALLOWED whitelist on purpose (an admin's
  // own browser making a raw request to team_connectors_save should never be
  // able to plant an arbitrary attacker-chosen key; only this dedicated,
  // server-generated path may set it). Writing directly here means that
  // whitelist can stay strict without this function's own key silently
  // getting dropped by it.
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const crypto = await import('crypto')
  const key = crypto.randomBytes(24).toString('hex')
  const patch = { id: 'default', api_key: key, api_enabled: true, updated_by: me.email || null, updated_at: new Date().toISOString() }
  const r = await supabaseAdmin('team_mapping_connectors', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(patch),
  })
  if (!r.ok) throw new Error('Could not save the new key: ' + (await r.text()).slice(0, 300))
  const saved = await r.json()
  return Array.isArray(saved) ? saved[0] : saved
}

// ---------------------------------------------------------------------
// LeadSquared per-user detail cache (team_mapping_ls_detail_cache) -- see
// supabase/sql/team_mapping_ls_detail_cache_setup.sql for the full reasoning.
// Short version: there is no cheap way to ask LeadSquared "who is on team X",
// only an expensive per-user call that already returns Team/Virtual DID/Phone/
// Manager -- the exact same call the live table's Phone/Virtual DID/Team columns
// already make per visible page. This cache exists so the Frapp coaches push
// (below) doesn't need to sweep the whole ~3,380-person roster live inside
// one request. Populated client-driven, in batches of 60 (team_user_detail,
// already built, unchanged) -- same "no real background worker on Vercel
// serverless" pattern the bulk-import feature already uses elsewhere on this
// page, just for a sweep instead of an import.
async function saveDetailCacheBatch(details) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const rows = (details || [])
    .filter(d => d && d.id)
    .map(d => ({
      ls_user_id: d.id,
      email: d.email || null,
      phone_main: d.phoneMain || null,
      airtel_number: d.airtelNumber || null,
      manager_name: d.managerName || null,
      manager_email: d.managerEmail || null,
      team_id: d.teamId || null,
      team_name: d.teamName || null,
      synced_at: new Date().toISOString(),
    }))
  if (!rows.length) return { saved: 0 }
  const r = await supabaseAdmin('team_mapping_ls_detail_cache', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows),
  })
  if (!r.ok) throw new Error('Cache save failed: ' + (await r.text()).slice(0, 300))
  return { saved: rows.length }
}

async function getDetailCacheStatus() {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const r = await supabaseAdmin('team_mapping_ls_detail_cache?select=ls_user_id&limit=1', {
    headers: { Prefer: 'count=exact', Range: '0-0' },
  })
  const contentRange = r.headers.get('content-range') || ''
  const count = parseInt(contentRange.split('/')[1] || '0', 10) || 0
  const r2 = await supabaseAdmin('team_mapping_ls_detail_cache?select=synced_at&order=synced_at.desc&limit=1')
  const rows2 = r2.ok ? await r2.json() : []
  return { count, lastSyncedAt: (rows2[0] && rows2[0].synced_at) || null }
}

// Every already-cached email, so the client-driven sweep (syncCoachDirectory
// in TeamMappingDashboard.jsx) can skip whoever a previous run already
// finished and resume instead of re-walking the whole roster from the start.
// PostgREST caps a single response at 1000 rows regardless of what's asked
// for, hence the Range-header paging -- same lesson this codebase already
// learned the hard way for overall_bq_daily/leverage_careers_daily.
// PostgREST caps a single response at 1000 rows no matter what's asked for --
// the same lesson this codebase already learned the hard way for
// overall_bq_daily/leverage_careers_daily. This cache table already holds the
// FULL ~3,389-person roster (deliberately, so the Frapp filter can see
// everyone), which is well past that cap, so every read of it -- not just
// this one -- has to page with the Range header or it silently only sees the
// first ~1000 rows (in whatever order Postgres happens to return, not
// necessarily alphabetical or by any field this code controls).
async function fetchAllDetailCacheRows(select) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const all = []
  for (let offset = 0; ; offset += 1000) {
    const r = await supabaseAdmin(`team_mapping_ls_detail_cache?select=${select}`, {
      headers: { Range: `${offset}-${offset + 999}` },
    })
    if (!r.ok) break
    const rows = await r.json()
    all.push(...rows)
    if (rows.length < 1000) break
  }
  return all
}

async function getDetailCacheEmails() {
  const rows = await fetchAllDetailCacheRows('email')
  return { emails: rows.map(r => r.email).filter(Boolean) }
}

// What the Roster tab's advanced filter uses for Region/Call Transfer -- those
// two need Virtual DID for the WHOLE roster to filter correctly, but Virtual
// DID has no bulk LeadSquared source (see fetchLeadSquaredTeamUsers' own
// comment), so a live whole-roster fetch isn't possible on every page load.
// This cache table already holds Virtual DID for the whole roster -- it's the
// SAME source buildFrappCoachList (the real Frapp push) already relies on, so
// filtering here matches what an actual push would send, at the cost of being
// only as fresh as the last "Sync coach directory" run (surfaced to the user
// via lastSyncedAt, same as the Connectors tab's own cache-status display).
async function getTeamCacheLookup() {
  const rows = await fetchAllDetailCacheRows('email,airtel_number,team_name,synced_at')
  const lastSyncedAt = rows.reduce((max, r) => (r.synced_at && (!max || r.synced_at > max)) ? r.synced_at : max, null)
  return { rows, lastSyncedAt }
}

// ---------------------------------------------------------------------
// Frapp "coaches" push -- see supabase/sql/team_mapping_connectors_add_frapp.sql.
// Eligibility (2026-09, rewritten -- explicit instruction: "the conditions
// ... sales group and active, call transfer") is Active + Call Transfer = Yes,
// i.e. classifyFutworkProject(groups).project is truthy (shared/futworkProject.mjs)
// -- the SAME Sales-Group-based rule the Roster table's own Futwork Project/
// Call Transfer columns use, no longer tied to any specific LeadSquared Team.
// name/email/status come fresh from the cheap bulk Users.Get call (1 request)
// rather than the cache, so status in particular is never stale; mobile
// comes from the cache (airtel_number -- confirmed as the right "mobile"
// field directly by the person who supplied this API spec, NOT PhoneMain);
// country comes from the existing manual mapping if set, informational only
// -- never a gate on whether someone gets pushed (see buildFrappCoachList's
// noCountry).
//
// How a person going inactive is handled: there is no per-record "remove" or
// "inactive" field in Frapp's own update-coaches spec, only a full array of
// current coaches. So every push sends the CURRENT complete filtered list --
// whoever no longer qualifies (went inactive, left the team) is simply absent
// from this run's payload, rather than sent with some deactivated flag.
// CONFIRMED correct by Futwork directly (2026-08-24): "It is a bulk override
// API. With every request, the updated payload will replace the existing DID
// list in our database." So a departed coach is genuinely gone from Frapp's
// side the moment they're absent from a push -- no separate removal signal
// needed. (Also: this is literally a call-routing list -- Futwork calls it
// the "Call Transfer DIDs list" -- mobile is the number a call for that
// country/corridor gets transferred to, not just a directory field.)
//
// How a NEW joiner is handled: fetchLeadSquaredTeamUsers (below) is the cheap
// bulk call -- it's re-run fresh on every single preview/push, so a brand new
// Active user shows up here immediately, at zero extra cost. What it does NOT
// return is Team/Virtual DID (LeadSquared only exposes those per-user), so
// a genuinely new person has no cache row yet. Rather than make "someone
// joined" a manual "click Sync coach directory" step, autoHealMissingCoaches
// fetches detail for just the handful of newly-missing people, inline, right
// here -- so "comes in -> gets pushed" needs no separate action, same as
// "goes inactive -> drops out" already didn't. Bounded (FRAPP_AUTO_FETCH_MAX)
// so an abnormally large gap (cache wiped, first run before any sync existed)
// degrades to the old "N uncached, run a full sync" behavior instead of
// risking this request's own time budget.
// classifyPhoneRegion (the plain, team-agnostic version) and
// classifyFutworkProject live in shared/ (not here) so the "Indian vs
// International" call and the Sales-Group eligibility call are each made in
// exactly one place -- TeamMappingDashboard.jsx's own Region/Futwork Project/
// Call Transfer columns read the identical functions, so what a human sees
// on screen can never disagree with what this API actually enforces.
const FRAPP_COACHES_URL = 'https://asia-south1-frapp-prod.cloudfunctions.net/gcf-connector-leverage/update-coaches'
const FRAPP_AUTO_FETCH_MAX = 240   // healed inline per preview/push call, at most
const FRAPP_AUTO_FETCH_CHUNK = 60  // fetchLeadSquaredUserDetails' own per-call cap
const sleepMs = ms => new Promise(res => setTimeout(res, ms))

async function autoHealMissingCoaches(creds, users, missing) {
  const toFetch = missing.slice(0, FRAPP_AUTO_FETCH_MAX)
  const byId = {}
  users.forEach(u => { byId[u.id] = u })
  const emailById = {}
  toFetch.forEach(u => { emailById[u.id] = u.email })
  const healed = []
  for (let i = 0; i < toFetch.length; i += FRAPP_AUTO_FETCH_CHUNK) {
    const chunk = toFetch.slice(i, i + FRAPP_AUTO_FETCH_CHUNK)
    const fresh = await fetchLeadSquaredUserDetails(creds, chunk.map(u => u.id), byId)
    const withEmail = fresh.map(d => ({ ...d, email: emailById[d.id] || null }))
    await saveDetailCacheBatch(withEmail).catch(() => {})
    healed.push(...withEmail)
    // A single chunk (<=60 parallel calls) stays under LeadSquared's 72-per-5s
    // limit on its own; only pause between chunks, when there's a second one.
    if (i + FRAPP_AUTO_FETCH_CHUNK < toFetch.length) await sleepMs(1200)
  }
  return { healed, remaining: missing.length - toFetch.length }
}

async function buildFrappCoachList(creds) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const { classifyPhoneRegion } = await import('../shared/didRegion.mjs')
  const { classifyFutworkProject, liveCountryFor } = await import('../shared/futworkProject.mjs')
  // fetchAllDetailCacheRows pages past PostgREST's 1000-row cap -- a plain,
  // unpaginated select here silently saw only the first ~1000 of 3,389 cached
  // people (whichever order Postgres happened to return), so most of the
  // roster read as "not cached" even right after a full successful sync.
  // Caught live 2026-08-24: a direct comparison of the full cache against the
  // live active roster found 0 people actually missing, while this function's
  // own (unpaginated) join reported 180 -- confirming the cap, not a real gap.
  const [users, cacheRows, manualRes] = await Promise.all([
    fetchLeadSquaredTeamUsers(creds),
    fetchAllDetailCacheRows('email,airtel_number,team_name'),
    supabaseAdmin('team_mapping_manual?select=ls_email,country'),
  ])
  const manualRows = manualRes.ok ? await manualRes.json() : []
  const cacheByEmail = {}
  cacheRows.forEach(r => { if (r.email) cacheByEmail[r.email.toLowerCase()] = r })
  const countryByEmail = {}
  manualRows.forEach(r => { if (r.ls_email) countryByEmail[r.ls_email.toLowerCase()] = r.country })

  // Eligibility is Sales-Group-based now (2026-09, explicit instruction:
  // "the conditions ... sales group and active, call transfer") -- Active AND
  // Call Transfer = Yes, i.e. classifyFutworkProject(groups).project is
  // truthy. Byte-identical to the Roster table's own Futwork Project/Call
  // Transfer columns, so a person marked "Call Transfer: Yes" on screen is
  // guaranteed to also qualify here. No longer tied to LeadSquared Team
  // membership at all -- that was the old (now-removed) condition.
  const activeUsers = users.filter(u => u.status === 'Active' && u.email && classifyFutworkProject(u.groups).project)

  // Self-heal: anyone eligible right now but never swept for Virtual DID gets
  // fetched live, right here -- this is what makes a new joiner need zero
  // manual steps. Only runs at all when there's a real gap.
  let autoHealed = 0
  const missing = activeUsers.filter(u => !cacheByEmail[u.email.toLowerCase()])
  if (missing.length) {
    const { healed } = await autoHealMissingCoaches(creds, users, missing)
    autoHealed = healed.length
    healed.forEach(d => {
      if (d.email) cacheByEmail[d.email.toLowerCase()] = { email: d.email, airtel_number: d.airtelNumber, team_name: d.teamName }
    })
  }

  let uncached = 0
  const skippedNoMobile = []
  // Country is informational only, never a gate -- someone with no real
  // Country on file still gets pushed. If they're in the Admission
  // Consulting or Student Recruitment Online sub-group, the bucket NAME
  // itself goes in place of a country (2026-09, explicit instruction: "Send
  // Admission Consultation, Student Recruitment in the place of country...
  // lets keep it simple") -- push-time only, never written back to
  // team_mapping_manual.country, so the real Country field/dropdown on the
  // Roster is untouched and automatically takes over the moment someone
  // picks a real value there. Offline Team / no-Sales-Group-match people have
  // no such label to fall back to, so those are what's left in `noCountry`.
  const noCountry = []
  // Enforced here, not just shown as a column: Frapp told us themselves their
  // API does "no validations on fields such as name, email, or other data
  // fields" -- so this app is the ONLY thing standing between a non-Indian
  // number and their live call-routing system. classifyPhoneRegion is the
  // same number-format rule the roster table's "Virtual DID" column relies
  // on (via classifyDidRegion), used here WITHOUT the Team restriction that
  // function also carries, since eligibility above is Sales-Group-based now.
  const skippedInternational = []
  const coaches = []
  activeUsers.forEach(u => {
    const key = u.email.toLowerCase()
    const cached = cacheByEmail[key]
    if (!cached) { uncached++; return }
    const mobile = (cached.airtel_number || '').trim()
    let country = (countryByEmail[key] || '').trim()
    if (!mobile) { skippedNoMobile.push(u.email); return }
    if (classifyPhoneRegion(mobile) !== 'Indian') { skippedInternational.push(u.email); return }
    if (!country) {
      const live = liveCountryFor(u.groups)
      if (live) country = live
      else noCountry.push(u.email)
    }
    // Futwork (2026-10-26): "10 digits only without any sign" -- a leading + or - turns into a formula in their Excel
    // ("+91-8069..." became "-8069..."). Region was already checked above on the raw value, so strip to the last 10 digits here.
    const mobile10 = mobile.replace(/\D/g, '').slice(-10)
    if (mobile10.length !== 10) { skippedNoMobile.push(u.email); return }
    coaches.push({ name: u.name, mobile: mobile10, email: u.email, country })
  })
  return {
    coaches,
    uncached,
    autoHealed,
    skippedNoMobile,
    noCountry,
    skippedInternational,
    totalActive: activeUsers.length,
  }
}

// Diffs the coaches about to be pushed against the emails in the last
// SUCCESSFUL frapp_push activity row -- this is "log failures/success of
// every push to remove or add", the actual audit trail an admin can read in
// History, not just a single overwritten "last status" line. Returns
// {added:null, removed:null} (not empty arrays) when there's no prior
// successful push to compare against, so the UI can say "first push" rather
// than falsely claiming everyone was "added".
async function diffAgainstLastFrappPush(currentEmails) {
  try {
    const { supabaseAdmin } = await import('../lib/auth.mjs')
    const r = await supabaseAdmin('team_mapping_activity?select=detail&type=eq.frapp_push&status=eq.done&order=created_at.desc&limit=1')
    if (!r.ok) return { added: null, removed: null }
    const rows = await r.json()
    const raw = rows[0] && rows[0].detail
    if (!raw) return { added: null, removed: null }
    let prevDetail
    try { prevDetail = JSON.parse(raw) } catch { return { added: null, removed: null } }
    const prevEmails = new Set(prevDetail.emails || [])
    const currentSet = new Set(currentEmails)
    return {
      added: currentEmails.filter(e => !prevEmails.has(e)),
      removed: Array.from(prevEmails).filter(e => !currentSet.has(e)),
    }
  } catch { return { added: null, removed: null } }
}

async function logFrappPushActivity({ status, built, added, removed, error }, me) {
  try {
    await logTeamActivity({
      type: 'frapp_push',
      label: status === 'done' ? `Pushed ${built.coaches.length} coach(es) to Frapp` : 'Push to Frapp failed',
      status,
      total: built.coaches.length,
      done: status === 'done' ? built.coaches.length : 0,
      failed: status === 'done' ? 0 : 1,
      // noCountry no longer excludes anyone (see buildFrappCoachList) -- only
      // skippedNoMobile/skippedInternational are genuine exclusions.
      skipped: (built.skippedNoMobile || []).length + (built.skippedInternational || []).length,
      detail: JSON.stringify({
        emails: built.coaches.map(c => c.email),
        added: added || [], removed: removed || [],
        skippedNoMobile: built.skippedNoMobile || [],
        noCountry: built.noCountry || [],
        skippedInternational: built.skippedInternational || [],
        error: error || null,
      }),
    }, me)
  } catch (_) { /* the push itself already succeeded/failed independently of whether we could log it */ }
}

async function frappPush(creds, me) {
  const built = await buildFrappCoachList(creds)
  const apiKey = process.env.FRAPP_COACHES_API_KEY
  if (!apiKey) throw new Error('FRAPP_COACHES_API_KEY is not set in Vercel env')
  const currentEmails = built.coaches.map(c => c.email)
  const { added, removed } = await diffAgainstLastFrappPush(currentEmails)
  let r, text
  try {
    r = await fetch(FRAPP_COACHES_URL, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ coaches: built.coaches }),
    })
    text = await r.text()
  } catch (e) {
    const msg = 'error: ' + String((e && e.message) || e).slice(0, 200)
    await patchFrappStatus(msg, null)
    await logFrappPushActivity({ status: 'failed', built, added, removed, error: msg }, me)
    throw e
  }
  let data
  try { data = JSON.parse(text) } catch { data = text }
  const status = r.ok ? `ok (${built.coaches.length} pushed)` : `error: HTTP ${r.status} -- ${String(typeof data === 'string' ? data : JSON.stringify(data)).slice(0, 150)}`
  await patchFrappStatus(status, r.ok ? built.coaches.length : null)
  await logFrappPushActivity({ status: r.ok ? 'done' : 'failed', built, added, removed, error: r.ok ? null : status }, me)
  if (!r.ok) throw new Error('Frapp update-coaches failed: HTTP ' + r.status + ' -- ' + (typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 300)))
  return { ...built, frappResponse: data, added, removed }
}

async function patchFrappStatus(status, count) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const patch = { frapp_last_status: status, frapp_last_at: new Date().toISOString() }
  if (count != null) patch.frapp_last_count = count
  await supabaseAdmin('team_mapping_connectors?id=eq.default', { method: 'PATCH', body: JSON.stringify(patch) }).catch(() => {})
}

// Plain, short, professional text -- this is a routine ops notification
// channel, not the CEO Slack report machinery in api/send-report.mjs (which
// this deliberately does NOT reuse: that system's guarded-channel/PIN
// ceremony exists because IT posts to a channel the CEO reads, and would be
// pure friction here). One line per event type, no emoji -- matches this
// app's own "no emoji in Quantum's UI" convention extended to its routine
// (non-report) Slack traffic too.
function teamMappingSlackText(event) {
  const who = event.by ? ` (by ${event.by})` : ''
  if (event.kind === 'delete') return `Team Mapping: removed mapping for ${event.label || event.target_email}${who}`
  if (event.kind === 'restore') return `Team Mapping: restored mapping for ${event.label || event.target_email}${who}`
  if (event.kind === 'import') {
    const s = event.summary || {}
    return `Team Mapping: bulk import "${event.label || 'import'}" finished -- ${s.done || 0} done, ${s.failed || 0} failed, ${s.skipped || 0} skipped${who}`
  }
  if (event.kind === 'create_users') {
    const s = event.summary || {}
    return `Team Mapping: bulk create users "${event.label || 'create users'}" finished -- ${s.done || 0} created, ${s.failed || 0} failed, ${s.skipped || 0} skipped${who}`
  }
  if (event.kind === 'create_user') return `Team Mapping: created a new LeadSquared user for ${event.label || event.target_email}${who}`
  const fields = Object.keys(event.changes || {})
  const changeText = fields.length
    ? fields.map(f => `${f}: ${(event.changes[f].from) || '(empty)'} -> ${(event.changes[f].to) || '(empty)'}`).join(', ')
    : 'no field changes'
  return `Team Mapping: edited mapping for ${event.label || event.target_email}${who} -- ${changeText}`
}

// Same request shape as api/send-report.mjs's postToSlackBot, kept as its own
// small copy rather than a cross-file import -- this file already avoids
// every static import (including of its own siblings) to stay clear of the
// ERR_REQUIRE_ESM risk documented at the top of this file.
async function postTeamMappingSlack(channel, text) {
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) throw new Error('SLACK_BOT_TOKEN is not set')
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ channel, text }),
  })
  const data = await res.json().catch(() => ({}))
  if (!data.ok) throw new Error('Slack: ' + (data.error || 'unknown error'))
}

async function postTeamMappingWebhook(url, event) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'quantum_team_mapping', at: new Date().toISOString(), ...event }),
  })
  if (!res.ok) throw new Error('Webhook responded ' + res.status)
}

// ---------------------------------------------------------------------------
// "Watch my team" (supabase/sql/team_mapping_watchers_setup.sql) -- an admin
// subscribes a real person (by email, not a Quantum login -- most of the
// LeadSquared roster has none) to a node in the Org Chart (an ASM/SM or SSM's
// name), and that person gets a Slack DM whenever the team under that node
// changes. node_key is normalized the same way the org chart itself groups
// near-duplicate spellings, so watching "Kartikey Kedia" keeps working even
// if a future edit types it slightly differently.
function normalizeWatchKey(s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase() }

async function listTeamWatchers() {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const r = await supabaseAdmin('team_mapping_watchers?select=*&order=created_at.desc')
  if (!r.ok) throw new Error('team_mapping_watchers may not exist yet -- run supabase/sql/team_mapping_watchers_setup.sql')
  return await r.json()
}
async function addTeamWatcher(body, me) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const nodeKey = normalizeWatchKey(body && body.node_key)
  const email = String((body && body.subscriber_email) || '').trim().toLowerCase()
  if (!nodeKey) throw new Error('node_key is required')
  if (!email) throw new Error('subscriber_email is required')
  const payload = { node_key: nodeKey, node_label: (body && body.node_label) || nodeKey, subscriber_email: email, created_by: me.email || null }
  const r = await supabaseAdmin('team_mapping_watchers?on_conflict=node_key,subscriber_email', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(payload),
  })
  if (!r.ok) throw new Error('Could not add watcher: ' + (await r.text()).slice(0, 300))
  const saved = await r.json()
  return Array.isArray(saved) ? saved[0] : saved
}
async function removeTeamWatcher(id) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  if (!id) throw new Error('id is required')
  const r = await supabaseAdmin('team_mapping_watchers?id=eq.' + encodeURIComponent(id), { method: 'DELETE' })
  if (!r.ok) throw new Error('Could not remove watcher: ' + (await r.text()).slice(0, 300))
  return { deleted: id }
}

// Same lookup-then-DM pattern Slack itself recommends for bot DMs: resolve
// the person's Slack user id from their email, then chat.postMessage straight
// at that user id (Slack opens/reuses the DM channel implicitly). Requires
// the bot to have the users:read.email scope -- NOT currently granted to this
// workspace's bot per this app's own Slack setup notes (chat:write,
// channels:read, files:write only) -- so this will throw "missing_scope"
// until an admin adds that scope and reinstalls the app, same caveat this
// codebase already documents for every other "needs a new Slack scope" case.
async function postTeamMappingSlackDM(email, text) {
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) throw new Error('SLACK_BOT_TOKEN is not set')
  const lookupRes = await fetch('https://slack.com/api/users.lookupByEmail?email=' + encodeURIComponent(email), {
    headers: { Authorization: `Bearer ${token}` },
  })
  const lookup = await lookupRes.json().catch(() => ({}))
  if (!lookup.ok) throw new Error('Slack: no Slack account found for ' + email + (lookup.error ? ' (' + lookup.error + ')' : ''))
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ channel: lookup.user.id, text }),
  })
  const data = await res.json().catch(() => ({}))
  if (!data.ok) throw new Error('Slack: ' + (data.error || 'unknown error'))
}

// Standalone test path -- sends a real DM without touching the watchers
// table or any real roster data, so verifying the Slack setup never requires
// a throwaway subscription or a real edit just to trigger one.
async function testWatcherDM(email, me) {
  const e = String(email || '').trim().toLowerCase()
  if (!e) throw new Error('email is required')
  await postTeamMappingSlackDM(e, `Team Mapping: test DM from ${me.email} -- if you can read this, "watch my team" DMs are wired up correctly.`)
  return { sent: e }
}

// Which watched nodes a given event actually touches -- an edit/restore's
// `changes.asm_sm`/`changes.ssm` moved someone FROM one node's team and TO
// another's (both affected); a delete's `snapshot` only had one team to leave.
function affectedWatchNodeKeys(event) {
  const keys = new Set()
  if (event.changes) {
    ;['asm_sm', 'ssm'].forEach(f => {
      const c = event.changes[f]
      if (c) {
        if (c.from) keys.add(normalizeWatchKey(c.from))
        if (c.to) keys.add(normalizeWatchKey(c.to))
      }
    })
  }
  if (event.snapshot) {
    ;['asm_sm', 'ssm'].forEach(f => { if (event.snapshot[f]) keys.add(normalizeWatchKey(event.snapshot[f])) })
  }
  keys.delete('')
  return Array.from(keys)
}

// Best-effort, never throws -- a missing table, a missing Slack scope, or one
// bad email should never be able to break the save that triggered this.
async function notifyTeamWatchers(event) {
  try {
    const keys = affectedWatchNodeKeys(event)
    if (!keys.length) return
    const { supabaseAdmin } = await import('../lib/auth.mjs')
    const filter = 'node_key=in.(' + keys.map(k => `"${k.replace(/"/g, '')}"`).join(',') + ')'
    const r = await supabaseAdmin('team_mapping_watchers?' + filter + '&select=*')
    if (!r.ok) return
    const watchers = await r.json()
    const seen = new Set()
    for (const w of watchers) {
      if (seen.has(w.subscriber_email)) continue
      seen.add(w.subscriber_email)
      await postTeamMappingSlackDM(w.subscriber_email, `You're watching ${w.node_label || w.node_key}'s team on Team Mapping.\n${teamMappingSlackText(event)}`).catch(() => {})
    }
  } catch { /* watchers are a best-effort layer on top of the real save */ }
}

// Overwrites the FIRST tab of an existing spreadsheet with the full current
// roster+manual snapshot -- a live mirror, not a fresh export-to-sheets.mjs
// file-per-click. Deliberately excludes Phone/Virtual DID/Reporting Manager: those
// need one LeadSquared call PER PERSON (fetchLeadSquaredUserDetails), fine for
// the ~50 rows a table page shows but far too expensive to redo for the whole
// ~3,380-person roster on every single manual edit.
async function syncTeamMappingSheet(sheetId, creds) {
  const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL
  const privateKey = (process.env.GOOGLE_SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n')
  if (!clientEmail || !privateKey) throw new Error('GOOGLE_SHEETS_CLIENT_EMAIL/GOOGLE_SHEETS_PRIVATE_KEY are not set')
  const { JWT } = await import('google-auth-library')
  const auth = new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/spreadsheets'] })
  const { access_token } = await auth.authorize()

  const { rows } = await fetchTeamUsersMerged(creds)
  // 'Level' dropped 2026-08 (retired, see TEAM_MANUAL_FIELDS' own comment) --
  // 12 columns now (A-L), not 13 (A-M), so both ranges below moved with it.
  const header = ['Name', 'Email', 'LS Role', 'Status', 'Groups', 'ASM/SM', 'ASM/SM Email', 'SSM', 'SSM Email', 'Role', 'Country', 'Centre Name']
  const grid = [header, ...rows.map(r => [
    r.name, r.email || '', (r.role || '').replace(/_/g, ' '), r.status, (r.groups || []).join('; '),
    r.manual?.asm_sm || '', r.manual?.asm_sm_email || '', r.manual?.ssm || '', r.manual?.ssm_email || '',
    r.manual?.role || '', r.manual?.country || '', r.manual?.centre_name || '',
  ])]

  const clearRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/A1:L20000:clear`, {
    method: 'POST', headers: { Authorization: `Bearer ${access_token}` },
  })
  if (!clearRes.ok) throw new Error('Could not clear the target sheet -- check the Sheet ID and that it is shared with ' + clientEmail)
  const writeRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/A1:L${grid.length}?valueInputOption=RAW`, {
    method: 'PUT', headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: grid }),
  })
  if (!writeRes.ok) {
    const e = await writeRes.json().catch(() => ({}))
    throw new Error(e.error?.message || 'Could not write to the target sheet')
  }
  return { rows: rows.length }
}

// SR Revenue fill for the Team Mapping tab of the ops sheet (2026-10-17, direct ask): column O =
// (this month's deposits credited to the coach in column G) x 2,50,000. The sheet is shared with the
// same service account the other sheet features use (Editor). Deposits are leverage_direct
// .enrolled_students_funnel_v2 rows whose DepositMade falls in the month, counted by UTC date: that is
// what Overall's date_of_transaction does too (checked: 26 vs 26 for 1-16 Oct, equal on every day).
// The owner is coach_email, lower-cased, with any +alias stripped (a few arrive as name+lc@...).
const SR_REVENUE_SHEET_ID = '1TVEjyPeKq7BN2B3hdgwm5xUV9lykknY8DuJkhjuWles'
const SR_REVENUE_TAB = 'Team Mapping'
const SR_REVENUE_PER_DEPOSIT = 250000
// AC / VAS revenue (2026-10-17): per coach, from Finance's "Source wise CIB" workbook. Each month has one tab of sales
// ("Oct Live 2026" for the month in progress, "Sep'2026" once closed), one row per payment with Coach, CIB Amount and
// AC/VAS. AC Revenue = sum of CIB for AC rows x 0.90, VAS Revenue = sum of CIB for VAS rows x 0.95 (the 10% / 5% refund
// allowances named in the Team Mapping headers). CIB Amount is already Finance's net figure, so nothing else is deducted.
const CIB_SHEET_ID = '1MIbHGyTHLo_WnthZxAX_ZRFokPo83JBIWs1n4_QYzFs'
const AC_REFUND_FACTOR = 0.9
const VAS_REFUND_FACTOR = 0.95
const MON_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
async function sheetsWriteToken() {
  const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL
  const privateKey = (process.env.GOOGLE_SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n')
  if (!clientEmail || !privateKey) throw new Error('GOOGLE_SHEETS_CLIENT_EMAIL/GOOGLE_SHEETS_PRIVATE_KEY are not set')
  const { JWT } = await import('google-auth-library')
  const auth = new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/spreadsheets'] })
  const { access_token } = await auth.authorize()
  return access_token
}

// MTD Scorecard Slack report only -- see the 'ql_split_totals' dispatch
// comment for full context. Reads the "QL Split" sheet's plain long table
// (Day / Provider / Vertical / Count, no header assumptions beyond column
// ORDER since the real header text is just human-readable labels) and sums
// Count by Vertical across BOTH providers (Futwork = Human, Futwork AI) for
// the given [since, until] window (both inclusive, 'YYYY-MM-DD'). Day comes
// back as Sheets' own locale date text (e.g. "9/1/2026" = 1 Sep 2026, not 9
// Jan) -- parsed as M/D/YYYY, matching the real sample checked live before
// building this.
const QL_SPLIT_SHEET_ID = '1h9VWj9laZKnhyg0eNUZi-wu7Ju59DunFrSaD9hx0Yfs'
async function fetchQlSplitSheetTotals(since, until) {
  const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL
  const privateKey = (process.env.GOOGLE_SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n')
  if (!clientEmail || !privateKey) throw new Error('GOOGLE_SHEETS_CLIENT_EMAIL/GOOGLE_SHEETS_PRIVATE_KEY are not set')
  const { JWT } = await import('google-auth-library')
  const auth = new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] })
  const { access_token } = await auth.authorize()
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${QL_SPLIT_SHEET_ID}/values/Sheet1!A2:D20000`, {
    headers: { Authorization: `Bearer ${access_token}` },
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error('QL Split sheet read failed (' + r.status + '): ' + (d.error?.message || 'unknown'))
  const sinceDate = new Date(since + 'T00:00:00')
  const untilDate = new Date(until + 'T00:00:00')
  let srQl = 0, acQl = 0, rowsInWindow = 0
  const daysSeen = new Set()
  for (const row of d.values || []) {
    const [dayStr, , vertical, countStr] = row
    if (!dayStr) continue
    const parts = String(dayStr).split('/')
    if (parts.length !== 3) continue
    const [m, day, y] = parts.map(Number)
    if (!m || !day || !y) continue
    const dt = new Date(y, m - 1, day)
    if (dt < sinceDate || dt > untilDate) continue
    const n = Number(countStr) || 0
    if (vertical === 'SR') srQl += n
    else if (vertical === 'AC') acQl += n
    else continue
    rowsInWindow++
    daysSeen.add(y + '-' + String(m).padStart(2, '0') + '-' + String(day).padStart(2, '0'))
  }
  // daysCovered lets the caller tell "the sheet is filled through the whole window" from
  // "the sheet is empty / still catching up" -- an all-zero total alone can't.
  // `days` (YYYY-MM-DD) lets the caller see exactly WHICH days the sheet has, so a day the sheet has not
  // filled yet (it runs about a day behind) can be covered some other way instead of dropping the split.
  return { srQl, acQl, totalQL: srQl + acQl, rowsInWindow, daysCovered: daysSeen.size, days: [...daysSeen].sort() }
}

// Marketing Review deck, "H1 CAC" slide only (2026-10-09, direct ask: "make a slide of this
// sheet"). A small hand-maintained Finance/Marketing table (A1:I20: Overall + channel columns,
// rows for spend, apps, AC sales, CAC, revenue, ROAS) read verbatim with its own formatting
// ("FORMATTED_VALUE", so the slide shows exactly what the sheet shows). The sheet is private,
// so this reads it with the same service account QL Split uses -- it has to be shared with
// GOOGLE_SHEETS_CLIENT_EMAIL. The tab is located by gid, not by name, so renaming it is safe.
const H1_CAC_SHEET_ID = '1DscyeC7ze653Uuo_SL-QJSD0Gc-BigdVQhcZFB9Rl7U'
const H1_CAC_SHEET_GID = 1849218898
async function fetchH1CacSheet() {
  const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL
  const privateKey = (process.env.GOOGLE_SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n')
  if (!clientEmail || !privateKey) throw new Error('GOOGLE_SHEETS_CLIENT_EMAIL/GOOGLE_SHEETS_PRIVATE_KEY are not set')
  const { JWT } = await import('google-auth-library')
  const auth = new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] })
  const { access_token } = await auth.authorize()
  const headers = { Authorization: `Bearer ${access_token}` }
  const mr = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${H1_CAC_SHEET_ID}?fields=sheets.properties(sheetId,title)`, { headers })
  const md = await mr.json().catch(() => ({}))
  if (!mr.ok) throw new Error('H1 CAC sheet read failed (' + mr.status + '): ' + (md.error?.message || 'unknown') + (mr.status === 403 || mr.status === 404 ? ' -- share the sheet with ' + clientEmail : ''))
  const tab = (md.sheets || []).map(x => x.properties).find(x => x && x.sheetId === H1_CAC_SHEET_GID)
  if (!tab) throw new Error('H1 CAC sheet tab (gid ' + H1_CAC_SHEET_GID + ') not found')
  const vr = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${H1_CAC_SHEET_ID}/values/${encodeURIComponent("'" + tab.title.replace(/'/g, "''") + "'!A1:J19")}?valueRenderOption=FORMATTED_VALUE`, { headers })
  const vd = await vr.json().catch(() => ({}))
  if (!vr.ok) throw new Error('H1 CAC sheet read failed (' + vr.status + '): ' + (vd.error?.message || 'unknown'))
  const width = 10
  const rows = (vd.values || []).map(r => Array.from({ length: width }, (_, i) => (r[i] == null ? '' : String(r[i]))))
  return { tab: tab.title, rows }
}

// Marketing Review deck, "What worked" and "What we're doing next" slides (2026-10-10, direct ask:
// "fetch the data from [the sheet tab]"). Two tabs of the H1_FY27_Marketing_Review sheet, read by
// gid (renaming a tab is safe) with the same service account; the sheet must be shared with
// GOOGLE_SHEETS_CLIENT_EMAIL. Rows are returned as plain text from the "#" header row down.
const MR_REVIEW_SHEET_ID = '1O31WSyw4n-n17L86BbUqkUT41uUb2Zn4i-hFZoWpwQI'
const MR_REVIEW_TABS = { whatWorked: 515309905, nextPriorities: 1904006102 }
async function fetchMarketingReviewTabs() {
  const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL
  const privateKey = (process.env.GOOGLE_SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n')
  if (!clientEmail || !privateKey) throw new Error('GOOGLE_SHEETS_CLIENT_EMAIL/GOOGLE_SHEETS_PRIVATE_KEY are not set')
  const { JWT } = await import('google-auth-library')
  const auth = new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] })
  const { access_token } = await auth.authorize()
  const headers = { Authorization: `Bearer ${access_token}` }
  const mr = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${MR_REVIEW_SHEET_ID}?fields=sheets.properties(sheetId,title)`, { headers })
  const md = await mr.json().catch(() => ({}))
  if (!mr.ok) throw new Error('Marketing Review sheet read failed (' + mr.status + '): ' + (md.error?.message || 'unknown') + (mr.status === 403 || mr.status === 404 ? ' -- share the sheet with ' + clientEmail : ''))
  const tabs = (md.sheets || []).map(x => x.properties)
  const out = {}
  for (const [key, gid] of Object.entries(MR_REVIEW_TABS)) {
    const tab = tabs.find(x => x && x.sheetId === gid)
    if (!tab) throw new Error('Marketing Review sheet tab (gid ' + gid + ') not found')
    const vr = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${MR_REVIEW_SHEET_ID}/values/${encodeURIComponent("'" + tab.title.replace(/'/g, "''") + "'!A1:C40")}?valueRenderOption=FORMATTED_VALUE`, { headers })
    const vd = await vr.json().catch(() => ({}))
    if (!vr.ok) throw new Error('Marketing Review sheet read failed (' + vr.status + '): ' + (vd.error?.message || 'unknown'))
    const all = (vd.values || []).map(r => [0, 1, 2].map(i => (r[i] == null ? '' : String(r[i]).trim())))
    const h = all.findIndex(r => r[0] === '#')
    out[key] = { tab: tab.title, items: all.slice(h + 1).filter(r => r[1]).map(r => ({ n: r[0], title: r[1], detail: r[2] })) }
  }
  return out
}

// The one function every save/delete/restore/finished-import routes through.
// Best-effort and independent per connector -- one connector failing (a dead
// webhook URL, the bot not yet invited to the Slack channel) never blocks or
// masks the other two, and never fails the actual save that triggered it
// (this is always called from inside a try/catch at the call site). Each
// connector's own last-run outcome is written back to the config row so the
// Connectors tab can show real status instead of "did it work? who knows."
async function notifyTeamMappingConnectors(event, creds) {
  const cfg = await getTeamConnectorsConfig()
  if (!cfg) return
  const now = new Date().toISOString()
  const patch = {}

  if (cfg.webhook_enabled && cfg.webhook_url) {
    try { await postTeamMappingWebhook(cfg.webhook_url, event); patch.webhook_last_status = 'ok'; patch.webhook_last_at = now }
    catch (e) { patch.webhook_last_status = 'error: ' + String((e && e.message) || e).slice(0, 200); patch.webhook_last_at = now }
  }
  if (cfg.slack_enabled && cfg.slack_channel) {
    try { await postTeamMappingSlack(cfg.slack_channel, teamMappingSlackText(event)); patch.slack_last_status = 'ok'; patch.slack_last_at = now }
    catch (e) { patch.slack_last_status = 'error: ' + String((e && e.message) || e).slice(0, 200); patch.slack_last_at = now }
  }
  if (cfg.sheet_enabled && cfg.sheet_id && creds) {
    try { const r = await syncTeamMappingSheet(cfg.sheet_id, creds); patch.sheet_last_status = `ok (${r.rows} rows)`; patch.sheet_last_at = now }
    catch (e) { patch.sheet_last_status = 'error: ' + String((e && e.message) || e).slice(0, 200); patch.sheet_last_at = now }
  }
  // Real-time Frapp re-push -- explicit instruction: "I want it real time, no
  // dependency on GitHub cron and etc... API is made for real time not for
  // scheduled job." This function is the ONE place every real Team Mapping
  // change already funnels through -- a single edit/delete/restore (from
  // saveTeamManual/deleteTeamManual, one call each) and a finished bulk
  // import/bulk create (from updateTeamActivity, once per whole batch, never
  // once per row) -- so hooking the push in here means it fires the instant
  // something changes on OUR side, with zero polling delay, and a bulk
  // operation still only pushes once at the end rather than once per row.
  // Frapp's own API is a full-list overwrite (confirmed directly by Futwork:
  // "With every request, the updated payload will replace the existing DID
  // list in our database") -- there is no per-person incremental endpoint on
  // their side, so "push just the one person who changed" isn't a real
  // option; frappPush() already re-sends the WHOLE current eligible list,
  // which is the only correct way to reflect a single change (add, edit, or
  // remove) on Frapp's end. Awaited, not fire-and-forget, for the same reason
  // logOpportunityActivity is awaited elsewhere in this file: Vercel can
  // freeze/terminate the function the instant the HTTP response is sent, and
  // a background push that never actually runs would defeat the entire point
  // of "real time". frappPush() logs its own success/failure (patchFrappStatus
  // + logFrappPushActivity), so a failure here is swallowed rather than
  // re-thrown -- one connector going down must never block a save or the
  // other connectors. Gated on frapp_enabled (Connectors > Frapp coaches push
  // > "Enabled") so an admin can pause auto-push without touching the page's
  // manual Preview/Push button, which always works regardless of this flag.
  //
  // The one case this genuinely cannot cover: someone's Sales Group or Active
  // status changing directly in LeadSquared itself, with no corresponding
  // action taken on this page. LeadSquared has no outbound webhook for that,
  // so nothing on our side can be notified the instant it happens -- the only
  // way to catch it is to poll, which is exactly the cron-based mechanism
  // just removed per this same instruction. That one gap is still closed by
  // clicking "Push to Frapp" manually on Connectors, or by any OTHER real
  // change on this page (which re-fetches everyone live, so it self-heals a
  // stale entry as a side effect) -- just not instantly, on its own.
  if (cfg.frapp_enabled && creds) {
    try { await frappPush(creds, { email: (event && event.by) || 'auto' }) }
    catch (e) { /* frappPush already logged its own failure -- nothing more to do here */ }
  }
  // Independent of the four connector toggles above -- a subscribed manager
  // gets DM'd regardless of whether the org has webhook/Slack-channel/Sheet/
  // Frapp connectors turned on at all.
  await notifyTeamWatchers(event)
  if (Object.keys(patch).length) {
    const { supabaseAdmin } = await import('../lib/auth.mjs')
    await supabaseAdmin('team_mapping_connectors?id=eq.default', { method: 'PATCH', body: JSON.stringify(patch) }).catch(() => {})
  }
}

// "Test connection" for one connector at a time, regardless of that
// connector's own enabled flag -- lets an admin check a webhook URL or Slack
// channel actually works BEFORE flipping it on, same self-service pattern as
// every other "Test connection" button in Settings > Data Sources.
async function testTeamConnector(which, me, creds) {
  const cfg = await getTeamConnectorsConfig()
  if (!cfg) throw new Error('Save the connector settings first, then test them')
  const testEvent = { kind: 'edit', label: 'Test person', target_email: 'test@leverageedu.com', by: me.email, changes: { role: { from: null, to: 'Test' } } }
  const now = new Date().toISOString()
  const patch = {}
  if (which === 'webhook') {
    if (!cfg.webhook_url) throw new Error('Enter a webhook URL first')
    try { await postTeamMappingWebhook(cfg.webhook_url, { ...testEvent, test: true }); patch.webhook_last_status = 'ok (test)' }
    catch (e) { patch.webhook_last_status = 'error: ' + String((e && e.message) || e).slice(0, 200) }
    patch.webhook_last_at = now
  } else if (which === 'slack') {
    if (!cfg.slack_channel) throw new Error('Enter a Slack channel first')
    try { await postTeamMappingSlack(cfg.slack_channel, 'Team Mapping: this is a test notification -- connectors are wired up correctly.'); patch.slack_last_status = 'ok (test)' }
    catch (e) { patch.slack_last_status = 'error: ' + String((e && e.message) || e).slice(0, 200) }
    patch.slack_last_at = now
  } else if (which === 'sheet') {
    if (!cfg.sheet_id) throw new Error('Enter a Sheet ID first')
    try { const r = await syncTeamMappingSheet(cfg.sheet_id, creds); patch.sheet_last_status = `ok (${r.rows} rows)` }
    catch (e) { patch.sheet_last_status = 'error: ' + String((e && e.message) || e).slice(0, 200) }
    patch.sheet_last_at = now
  } else {
    throw new Error('Unknown connector')
  }
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const r = await supabaseAdmin('team_mapping_connectors?id=eq.default', { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch) })
  const saved = r.ok ? await r.json() : null
  return Array.isArray(saved) ? saved[0] : saved
}

// SUPERSEDED 2026-12-12: the no-token (org-wide) response now needs a Quantum
// login with Coach NPS access; only a signed ?c= coach link works without one.
// Original note: public, unauthenticated, no secret gate, same reasoning as
// team_export_pull below: this powers the standalone "Coach NPS Pulse" page
// (public/coach-nps-pulse.html), served with no Quantum login so stakeholders
// without a company account can view it. The page calls this on every load
// instead of embedding a static, once-a-day-rebuilt dataset -- so there is no
// scheduled rebuild/redeploy for this feature at all; it's just always current.
// Only ever returns coach names + ratings + manager/SSM names -- no student
// PII, no financial data -- so an open read endpoint is an acceptable trade.
const NPS_SHEET_ID = '1mxT4nfulrsJQaCRwuIdhU5ERHuguiYZZ4Auy9wtn-Sc'
const NPS_MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 }
function parseNpsSheetDate(s) {
  const m = String(s || '').trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/)
  if (!m) return null
  const day = parseInt(m[1], 10)
  const mon = NPS_MONTHS[m[2]]
  const year = parseInt(m[3], 10)
  if (mon === undefined || !day || !year) return null
  return year + '-' + String(mon + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0')
}
async function fetchNpsSheetValues(accessToken, range) {
  const r = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + NPS_SHEET_ID + '/values/' + encodeURIComponent(range), {
    headers: { Authorization: 'Bearer ' + accessToken },
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error('NPS sheet read failed (' + r.status + '): ' + (d.error && d.error.message || 'unknown'))
  return d.values || []
}

// Per-coach private links for the same public Coach NPS Pulse page: a token is
// base64url(email) + '.' + HMAC-SHA256(email, COACH_LINK_SECRET).slice(0,24 hex) --
// self-contained (no lookup table needed), unforgeable without the secret, and
// deliberately does NOT gate the endpoint behind Quantum login (matches the page's
// own "anyone, no login" design -- see handleNpsDashboard's comment above). Only
// used to filter which rows a given link's viewer sees, never to authenticate.
async function signCoachToken(email) {
  const secret = process.env.COACH_LINK_SECRET
  if (!secret) throw new Error('COACH_LINK_SECRET is not set')
  const crypto = await import('crypto')
  const norm = String(email || '').trim().toLowerCase()
  const b64 = Buffer.from(norm, 'utf8').toString('base64url')
  const sig = crypto.createHmac('sha256', secret).update(norm).digest('hex').slice(0, 24)
  return b64 + '.' + sig
}
async function verifyCoachToken(token) {
  const secret = process.env.COACH_LINK_SECRET
  if (!secret || !token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [b64, sig] = parts
  let email
  try { email = Buffer.from(b64, 'base64url').toString('utf8') } catch { return null }
  const crypto = await import('crypto')
  const expected = crypto.createHmac('sha256', secret).update(email).digest('hex').slice(0, 24)
  const a = Buffer.from(sig, 'utf8'), b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  return email
}

async function handleNpsDashboard(req, res) {
  try {
    const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL
    const privateKey = (process.env.GOOGLE_SHEETS_PRIVATE_KEY || '').replace(/\\n/g, '\n')
    if (!clientEmail || !privateKey) {
      return res.status(500).json({ error: 'GOOGLE_SHEETS_CLIENT_EMAIL/GOOGLE_SHEETS_PRIVATE_KEY are not set' })
    }
    const { JWT } = await import('google-auth-library')
    const auth = new JWT({ email: clientEmail, key: privateKey, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] })
    const { access_token } = await auth.authorize()

    const [teamRows, extractRows] = await Promise.all([
      fetchNpsSheetValues(access_token, "'TeamMapping'!A2:L5000"),
      fetchNpsSheetValues(access_token, "'Extract'!A2:F20000"),
    ])

    const clean = v => (!v || v === '#N/A') ? null : String(v).trim()
    const team = {}
    for (const row of teamRows) {
      const email = (row[1] || '').trim().toLowerCase()
      if (!email) continue
      team[email] = {
        manager: clean(row[5]) || clean(row[4]) || 'Unmapped',
        ssm: clean(row[7]) || 'Unmapped',
      }
    }

    // ?c=<token> scopes this response to one coach's own rows only -- see
    // signCoachToken/verifyCoachToken above. An invalid/missing-secret token is a
    // hard 401 (never silently falls back to the full org-wide dataset).
    const coachToken = req.query && req.query.c
    let coachEmail = null
    if (coachToken) {
      coachEmail = await verifyCoachToken(coachToken)
      if (!coachEmail) return res.status(401).json({ error: 'Invalid or expired link' })
    } else {
      // 2026-12-12 security fix: the org-wide view (every coach, rating and
      // manager) used to be open to anyone with no login. Without a signed
      // coach link it now needs a Quantum session with Coach NPS access.
      const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
      const me = getSessionUser(req)
      if (!me || !canAccessDashboard(me.role, 'coach_nps')) {
        return res.status(401).json({ error: 'Sign in required', needsLogin: true })
      }
    }

    const rows = []
    let coachName = null
    for (const row of extractRows) {
      const dateStr = row[1], name = row[2], emailRaw = row[3], ratingStr = row[4], countStr = row[5]
      const email = (emailRaw || '').trim().toLowerCase()
      const iso = parseNpsSheetDate(dateStr)
      if (!email || !iso) continue
      if (coachEmail && email !== coachEmail) continue
      const rating = parseInt(ratingStr, 10)
      if (isNaN(rating)) continue
      const count = parseInt(countStr, 10) || 0
      const t = team[email] || {}
      rows.push([iso, (name || '').trim(), email, rating, count, t.manager || 'Unmapped', t.ssm || 'Unmapped'])
      if (coachEmail && !coachName && (name || '').trim()) coachName = (name || '').trim()
    }

    res.setHeader('Cache-Control', coachToken ? 'private, no-store' : 's-maxage=300, stale-while-revalidate=900')
    const out = { generated_at: new Date().toISOString().slice(0, 10), rows }
    if (coachEmail) out.coach = { email: coachEmail, name: coachName }
    return res.status(200).json(out)
  } catch (e) {
    return res.status(500).json({ error: String(e && e.message || e) })
  }
}

// The pull-based connector -- an external script/tool hits this with its own
// api_key on its own schedule, no Quantum session cookie at all. Handled
// separately, before this file's normal getSessionUser gate (see the bottom
// of this file), specifically so an automation with no human logged in can
// still reach it. Same field scope as the Sheet mirror, for the same reason
// (no per-user LeadSquared calls on a pull that could happen at any time).
async function handleTeamExportPull(req, res) {
  const apiKey = (req.query && req.query.api_key) || ''
  const cfg = await getTeamConnectorsConfig()
  if (!cfg || !cfg.api_enabled || !cfg.api_key || apiKey !== cfg.api_key) {
    return res.status(401).json({ error: 'Invalid or missing api_key' })
  }
  const creds = leadsquaredCreds()
  if (!creds.accessKey || !creds.secretKey) {
    return res.status(500).json({ error: 'LeadSquared is not configured' })
  }
  try {
    const { rows } = await fetchTeamUsersMerged(creds)
    const flat = rows.map(r => ({
      name: r.name, email: r.email, ls_role: (r.role || '').replace(/_/g, ' '), status: r.status, groups: r.groups || [],
      asm_sm: r.manual?.asm_sm || null, asm_sm_email: r.manual?.asm_sm_email || null,
      ssm: r.manual?.ssm || null, ssm_email: r.manual?.ssm_email || null,
      role: r.manual?.role || null, country: r.manual?.country || null,
      centre_name: r.manual?.centre_name || null, mapping_updated_at: r.manual?.updated_at || null,
    }))
    return res.status(200).json({ generated_at: new Date().toISOString(), count: flat.length, rows: flat })
  } catch (e) {
    return res.status(502).json({ error: String((e && e.message) || e) })
  }
}

// Import/export/edit/delete/restore activity log
// (supabase/sql/team_mapping_activity_setup.sql) -- what makes a bulk import
// genuinely survive the frontend modal closing: the frontend's own
// module-level store drives the actual row-by-row save loop (there's no real
// background worker on Vercel serverless), but every few rows it PATCHes the
// same row here, so the live progress is visible from this table regardless
// of whether the browser tab that started the import still has the modal
// open. Export events log a single already-finished row (client-side CSV
// generation is synchronous, so there's no progress to track). edit/delete/
// restore log a single already-finished row too, one per person, with the
// full before/after in `detail` -- see diffTeamManualFields/deleteTeamManual/
// restoreTeamManual above.
async function logTeamActivity(fields, me) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const payload = {
    type: fields.type || 'import',
    label: fields.label || null,
    target_email: fields.target_email || null,
    detail: fields.detail || null,
    status: fields.status || 'running',
    total: Number(fields.total) || 0,
    done: Number(fields.done) || 0,
    failed: Number(fields.failed) || 0,
    skipped: Number(fields.skipped) || 0,
    created_by: (me && me.email) || null,
    updated_at: new Date().toISOString(),
  }
  const r = await supabaseAdmin('team_mapping_activity', {
    method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(payload),
  })
  if (!r.ok) throw new Error('Could not create activity row: ' + (await r.text()).slice(0, 300))
  const saved = await r.json()
  return Array.isArray(saved) ? saved[0] : saved
}
// Kept under its original name for the two request modes that create a row
// directly from the frontend (bulk-import progress rows) rather than through
// one of the helpers above.
const createTeamActivity = logTeamActivity

async function updateTeamActivity(body, creds) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const id = body && body.id
  if (!id) throw new Error('id is required')
  const patch = { updated_at: new Date().toISOString() }
  ;['status', 'done', 'failed', 'skipped', 'total'].forEach(k => { if (body[k] !== undefined) patch[k] = body[k] })
  const r = await supabaseAdmin('team_mapping_activity?id=eq.' + encodeURIComponent(id), {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch),
  })
  if (!r.ok) throw new Error('Could not update activity row: ' + (await r.text()).slice(0, 300))
  const saved = await r.json()
  const row = Array.isArray(saved) ? saved[0] : saved
  // One aggregate notification per finished import (or bulk user-create), not
  // per row -- fired here (the ONLY place that sees the transition into a
  // terminal status) rather than from the frontend's own per-row save loop,
  // which never sees "done".
  if (row && (row.type === 'import' || row.type === 'create_users') && (patch.status === 'done' || patch.status === 'failed')) {
    await notifyTeamMappingConnectors({
      kind: row.type, label: row.label, by: row.created_by,
      summary: { done: row.done, failed: row.failed, skipped: row.skipped, total: row.total },
    }, creds).catch(() => {})
  }
  return row
}

async function listTeamActivity() {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const r = await supabaseAdmin('team_mapping_activity?select=*&order=created_at.desc&limit=60')
  if (!r.ok) throw new Error('team_mapping_activity may not exist yet -- run supabase/sql/team_mapping_activity_setup.sql')
  return await r.json()
}

async function handleLeadSquared(req, res, me) {
  // Gated on 'leadsquared' -- the id the LeadSquared page's own route guard uses
  // (src/App.jsx). This previously checked 'lq_ops' instead, which meant the
  // Settings checkbox that grants the LeadSquared page did not actually grant its
  // data: a custom viewer given 'leadsquared' got an empty, 403-ing page, while
  // one given 'lq_ops' could read LeadSquared data through the API without being
  // able to open the page. Matching the route guard makes the grant mean what the
  // UI says it means. (Admins and plain viewers are unaffected -- both ids resolve
  // the same for them.)
  // activity_schema/activity_dropdown_options power the Field Schema page under Lead
  // Qualification, a separate sidebar item from the LeadSquared page -- gated on its
  // own id ('lq_field_schema') rather than piggybacking on 'leadsquared', so access to
  // one can be granted/revoked independently of the other, matching how every other
  // sidebar page in this app gets its own PAGE_LIST id.
  // team_users/team_groups/team_manual_* power the separate Team Mapping page --
  // gated on its own id ('team_mapping') for the same reason.
  const { mode } = req.query || {}
  const FIELD_SCHEMA_MODES = ['activity_schema', 'activity_dropdown_options', 'opportunity_schema', 'lead_schema']
  const TEAM_ACTIVITY_MODES = ['team_activity_create', 'team_activity_update', 'team_activity_list']
  const TEAM_CONNECTOR_MODES = ['team_connectors_get', 'team_connectors_save', 'team_connectors_regenerate_key', 'team_connectors_test']
  const TEAM_WATCHER_MODES = ['team_watchers_list', 'team_watchers_add', 'team_watchers_remove', 'team_watchers_test_dm']
  // team_detail_cache_* back the "Sync coach directory" sweep; team_frapp_*
  // back the Frapp coaches push -- both admin-only end to end (see below),
  // same treatment as the connector config modes, since both involve either
  // writing to an external system or reading data scoped for that push.
  // team_frapp_push_auto is the LeadSquared-side safety net (see the
  // x-lq-webhook-secret bypass at the bottom of this file): LeadSquared's own
  // User Automation has no event trigger for a User being created, deactivated,
  // or moved between Sales Groups -- only clock triggers ("Start of a Workday",
  // "End of a Workday") -- confirmed 2026-09-04 against their own docs
  // (apidocs.leadsquared.com/create-a-webhook, help.leadsquared.com/triggers-user-automation).
  // So a change made directly in LeadSquared, with no corresponding save on
  // this page, can never be instant on either side. This mode is what a User
  // Automation rule (configured once, in LeadSquared's own UI) calls twice a
  // day to close that gap without anyone opening Quantum or editing anything --
  // it runs the exact same frappPush() as the real-time and manual paths.
  const TEAM_FRAPP_MODES = ['team_detail_cache_status', 'team_detail_cache_list', 'team_detail_cache_save', 'team_frapp_preview', 'team_frapp_push', 'team_frapp_push_auto', 'team_centre_options']
  // Both admin-only, same reasoning as TEAM_FRAPP_MODES: team_create_user writes
  // a real user into production LeadSquared (plus, optionally, a permission
  // template) -- team_permission_templates is just a read, but has no legitimate
  // use outside the Add User modal that needs it, so it gets the same treatment
  // rather than a narrower carve-out for one read-only mode.
  const TEAM_CREATE_USER_MODES = ['team_permission_templates', 'team_create_user']
  // create_opportunity writes a real Opportunity (and, if the SearchBy value matches no
  // existing lead, a real new Lead too) into production LeadSquared -- same admin-only
  // treatment as team_create_user, for the same reason. update_opportunity_by_id is the
  // same treatment for the direct-by-OpportunityId endpoint (see updateLeadSquaredOpportunity).
  const LEADSQUARED_WRITE_MODES = ['create_opportunity', 'update_opportunity_by_id', 'update_opportunity_bulk_async_submit', 'opportunity_async_check_results', 'update_user_reporting_manager', 'update_user_reporting_manager_bulk']
  // team_cache_lookup is deliberately its own read, NOT part of TEAM_FRAPP_MODES
  // (which is admin-only, gated below) -- the Roster tab's advanced filter needs
  // it for Region/Call Transfer, and that tab is readable by anyone with
  // team_mapping access, same as team_users/team_groups.
  const TEAM_MODES = ['team_users', 'team_groups', 'team_manual_save', 'team_manual_delete', 'team_manual_restore', 'team_user_detail', 'team_cache_lookup', ...TEAM_ACTIVITY_MODES, ...TEAM_CONNECTOR_MODES, ...TEAM_WATCHER_MODES, ...TEAM_FRAPP_MODES, ...TEAM_CREATE_USER_MODES]
  // Not Attempted gets its own page id (unlike live_ql_metrics, which is gated on
  // the shared 'leadsquared' id for historical reasons) so its own frontend
  // route/nav grant and this backend gate never drift apart.
  const NOT_ATTEMPTED_MODES = ['not_attempted_opportunities', 'attempted_not_closed_opportunities', 'disposition_status_lookup', 'attempt_count_lookup']
  const gateId = FIELD_SCHEMA_MODES.includes(mode) ? 'lq_field_schema' : TEAM_MODES.includes(mode) ? 'team_mapping' : NOT_ATTEMPTED_MODES.includes(mode) ? 'not_attempted' : 'leadsquared'
  const { canAccessDashboard } = await import('../lib/auth.mjs')
  // activity_types is read by BOTH the main LeadSquared page (gated on
  // 'leadsquared') and the Field Schema page (gated on 'lq_field_schema',
  // a separate grant) -- a user with only one of the two, e.g. granted
  // lq_field_schema but not leadsquared, got a hard 403 here that the Field
  // Schema page's own useSchema() never surfaces as an error (no `if (error)`
  // render branch), so the whole page just stayed blank. Confirmed live
  // 2026-08-25 for sneha@futwork.com, whose role has lq_field_schema only.
  const allowed = mode === 'activity_types'
    ? (canAccessDashboard(me.role, 'leadsquared') || canAccessDashboard(me.role, 'lq_field_schema'))
    : canAccessDashboard(me.role, gateId)
  if (!allowed) {
    return res.status(403).json({ error: 'Forbidden' })
  }
  // Writing a manual note (or logging an import/export) is admin-only regardless
  // of who else has been granted read access to the page -- matches every other
  // "view is grantable, edit is admin-only" surface in this app (e.g. Settings'
  // own per-tab admin gates). team_activity_list stays readable by anyone with
  // page access, same as team_users/team_groups. Connector config -- including
  // a webhook URL and an API key -- is admin-only end to end, both read and
  // write; the Connectors tab simply doesn't render for anyone else.
  // team_watchers_list is readable by anyone with page access (same as
  // team_activity_list) -- only adding/removing a subscription is admin-only,
  // since this is set up on someone's behalf, not day-to-day self-serve.
  if (['team_manual_save', 'team_manual_delete', 'team_manual_restore', 'team_activity_create', 'team_activity_update', 'team_watchers_add', 'team_watchers_remove', 'team_watchers_test_dm', ...TEAM_CONNECTOR_MODES, ...TEAM_FRAPP_MODES, ...TEAM_CREATE_USER_MODES, ...LEADSQUARED_WRITE_MODES].includes(mode) && me.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' })
  }
  // Cheap (env-var only, no network call) -- computed up front so the finished-
  // import notification below can fire a Sheet-sync connector without a second
  // "is LeadSquared configured" branch of its own.
  const creds = leadsquaredCreds()
  // The four activity/connector mode groups are pure Supabase reads/writes --
  // they don't touch LeadSquared at all, so they're dispatched here, before the
  // "LeadSquared must be configured" check below, rather than needlessly
  // depending on it.
  try {
    if (mode === 'team_activity_create') return res.status(200).json(await createTeamActivity(req.body || req.query, me))
    if (mode === 'team_activity_update') return res.status(200).json(await updateTeamActivity(req.body || req.query, creds))
    if (mode === 'team_activity_list') return res.status(200).json({ rows: await listTeamActivity() })
    if (mode === 'team_connectors_get') return res.status(200).json((await getTeamConnectorsConfig()) || {})
    if (mode === 'team_connectors_save') return res.status(200).json(await saveTeamConnectorsConfig(req.body || req.query, me))
    if (mode === 'team_connectors_regenerate_key') return res.status(200).json(await regenerateTeamApiKey(me))
    if (mode === 'team_connectors_test') return res.status(200).json(await testTeamConnector((req.body && req.body.which) || req.query.which, me, creds))
    if (mode === 'team_watchers_list') return res.status(200).json({ rows: await listTeamWatchers() })
    if (mode === 'team_watchers_add') return res.status(200).json(await addTeamWatcher(req.body || req.query, me))
    if (mode === 'team_watchers_remove') return res.status(200).json(await removeTeamWatcher((req.body && req.body.id) || req.query.id))
    if (mode === 'team_watchers_test_dm') return res.status(200).json(await testWatcherDM((req.body && req.body.email) || req.query.email, me))
    if (mode === 'team_detail_cache_status') return res.status(200).json(await getDetailCacheStatus())
    if (mode === 'team_detail_cache_list') return res.status(200).json(await getDetailCacheEmails())
    if (mode === 'team_detail_cache_save') return res.status(200).json(await saveDetailCacheBatch((req.body && req.body.details) || []))
    if (mode === 'team_cache_lookup') return res.status(200).json(await getTeamCacheLookup())
    if (mode === 'opportunity_activity_list') return res.status(200).json(await listOpportunityActivity())
    if (mode === 'opportunity_batches_list') return res.status(200).json(await listOpportunityBatches())
    // Own credential check -- this is a genuinely different LeadSquared host/auth (Async
    // API), not the sync accessKey/secretKey pair `creds` below is built from, so it can't
    // wait on that check further down.
    if (mode === 'update_opportunity_bulk_async_submit' || mode === 'opportunity_async_check_results') {
      const asyncCreds = leadsquaredAsyncCreds()
      if (!asyncCreds.host || !asyncCreds.apiKey) {
        return res.status(500).json({ error: 'LeadSquared Async API is not configured -- enable it in LeadSquared (My Profile > Settings > API and Webhooks > Async API), then set LEADSQUARED_ASYNC_HOST and LEADSQUARED_ASYNC_API_KEY in Vercel env.' })
      }
      if (!asyncCreds.accessKey || !asyncCreds.secretKey) {
        return res.status(500).json({ error: 'LeadSquared is not configured -- set LEADSQUARED_ACCESS_KEY and LEADSQUARED_SECRET_KEY in Vercel env.' })
      }

      if (mode === 'update_opportunity_bulk_async_submit') {
        const body = req.body || {}
        const rows = Array.isArray(body.rows) ? body.rows : []
        if (!rows.length) return res.status(200).json({ submitted: 0, total: 0, remaining: 0, batchId: body.batchId || null, continued: false })
        const batchId = body.batchId || (Date.now() + '-' + Math.random().toString(36).slice(2))
        const batchLabel = body.batchLabel || null
        const eventCode = body.eventCode != null ? String(body.eventCode) : null

        // A resumed/continued chunk skips any row already logged for this batch, so a
        // manual "resume" can never double-submit a row that already went out -- the
        // existing activity table IS the durable "have we done this one yet" record, no
        // separate job-state table needed. The internal chain call below already knows
        // exactly which rows are left (it sliced them itself) and skips this query via
        // skipAlreadyLogged:false.
        const { supabaseAdmin } = await import('../lib/auth.mjs')
        let toProcess = rows
        if (body.skipAlreadyLogged !== false) {
          const seen = new Set()
          for (let offset = 0; ; offset += 1000) {
            const r = await supabaseAdmin(
              'leadsquared_opportunity_activity?select=target_value&batch_id=eq.' + encodeURIComponent(batchId),
              { headers: { Range: offset + '-' + (offset + 999) } },
            )
            if (!r.ok) break
            const page = await r.json()
            if (!Array.isArray(page) || page.length === 0) break
            page.forEach(p => seen.add(p.target_value))
            if (page.length < 1000) break
          }
          if (seen.size) toProcess = rows.filter(r => !seen.has(String(r.opportunityId)))
        }

        // maxDuration on this file is 60s (see export const maxDuration below) -- 45s
        // leaves real margin for the continuation dispatch + response overhead rather than
        // racing the ceiling. 230ms between submits is ~4.3/sec, safely under this
        // endpoint's documented 25-per-5-second (5/sec) limit.
        const START = Date.now()
        const TIME_BUDGET_MS = 45000
        const PACE_MS = 230
        let submitted = 0
        for (; submitted < toProcess.length; submitted++) {
          if (Date.now() - START > TIME_BUDGET_MS) break
          const row = toProcess[submitted]
          let result = null, threw = null
          try { result = await updateLeadSquaredOpportunityAsync(asyncCreds, row) }
          catch (e) { threw = String((e && e.message) || e) }
          const data = result && result.data
          const accepted = data && data.RequestID
          await logOpportunityActivity({
            batch_label: batchLabel, batch_id: batchId,
            search_by_attr: 'OpportunityID', target_value: row.opportunityId, prospect_id: null,
            event_code: eventCode, overwrite_fields: false,
            status: threw ? 'failed' : accepted ? 'pending' : 'failed',
            request_id: accepted ? data.RequestID : null,
            exception_message: threw || (data && (data.ExceptionMessage || data.Message)) || (!accepted ? 'LeadSquared did not return a RequestId.' : null),
            request_json: result ? JSON.stringify(result.requestBody) : JSON.stringify(row),
            response_json: data ? JSON.stringify(data) : null,
          }, me).catch(() => {})
          if (submitted < toProcess.length - 1) await sleepMs(PACE_MS)
        }

        const remaining = toProcess.length - submitted
        let continued = false
        if (remaining > 0 && process.env.CRON_SECRET) {
          // Server calls itself with exactly the rows not yet submitted -- the browser that
          // made the ORIGINAL request is not involved in this call at all and may already be
          // closed. Dispatched (not awaited to full completion) so this invocation can return
          // promptly, but given a brief moment to actually leave the process first -- Vercel
          // can freeze a function immediately after it responds, so firing this as truly
          // fire-and-forget risked it never being sent at all.
          try {
            const proto = req.headers['x-forwarded-proto'] || 'https'
            const selfUrl = proto + '://' + req.headers.host + '/api/crm-leads?source=leadsquared&mode=update_opportunity_bulk_async_submit'
            fetch(selfUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-cron-secret': process.env.CRON_SECRET },
              body: JSON.stringify({ rows: toProcess.slice(submitted), batchId, batchLabel, eventCode, skipAlreadyLogged: false }),
            }).catch(() => {})
            await sleepMs(300)
            continued = true
          } catch (_) { /* best-effort -- a stalled chain can always be resumed manually from the UI by resubmitting the same file with the same batch */ }
        }
        return res.status(200).json({ submitted, total: rows.length, remaining, batchId, continued })
      }

      if (mode === 'opportunity_async_check_results') {
        const { supabaseAdmin } = await import('../lib/auth.mjs')
        const batchId = (req.body && req.body.batchId) || req.query.batchId || null
        const batchFilter = batchId ? ('batch_id=eq.' + encodeURIComponent(batchId)) : null
        let qs = 'leadsquared_opportunity_activity?select=id,request_id&status=eq.pending&request_id=not.is.null&order=created_at.asc'
        if (batchFilter) qs += '&' + batchFilter
        // Bounded to 200 per click -- keeps this fast and inside maxDuration; the button
        // says how many are still pending afterward, so checking again just continues.
        const r = await supabaseAdmin(qs, { headers: { Range: '0-199' } })
        if (!r.ok) return res.status(502).json({ error: 'Could not read pending rows.' })
        const pending = await r.json()
        let resolvedSuccess = 0, resolvedFailed = 0, stillPending = 0, checked = 0
        for (const row of pending) {
          checked++
          let statusData = null, threw = null
          try { statusData = await getLeadSquaredOpportunityAsyncStatus(asyncCreds, row.request_id) }
          catch (e) { threw = String((e && e.message) || e) }
          const ts = statusData && statusData.TaskStatus
          if (threw || !ts || ts.Status === 'In-Queue') { stillPending++ }
          else if (ts.Status === 'Success') {
            await supabaseAdmin('leadsquared_opportunity_activity?id=eq.' + row.id, {
              method: 'PATCH', headers: { Prefer: 'return=minimal' },
              body: JSON.stringify({ status: 'success', response_json: JSON.stringify(statusData) }),
            })
            resolvedSuccess++
          } else {
            await supabaseAdmin('leadsquared_opportunity_activity?id=eq.' + row.id, {
              method: 'PATCH', headers: { Prefer: 'return=minimal' },
              body: JSON.stringify({ status: 'failed', exception_message: (ts && ts.StatusReason) || 'LeadSquared reported a failure.', response_json: JSON.stringify(statusData) }),
            })
            resolvedFailed++
          }
          if (checked < pending.length) await sleepMs(230)
        }
        const stillPendingTotal = await countOpportunityActivity(supabaseAdmin, 'pending', batchFilter)
        return res.status(200).json({ checked, resolvedSuccess, resolvedFailed, stillPendingTotal: stillPendingTotal == null ? stillPending : stillPendingTotal })
      }
    }
  } catch (e) {
    return res.status(502).json({ error: String((e && e.message) || e) })
  }
  if (!creds.accessKey || !creds.secretKey) {
    return res.status(500).json({ error: 'LeadSquared is not configured -- set LEADSQUARED_ACCESS_KEY and LEADSQUARED_SECRET_KEY in Vercel env.' })
  }
  const { since, until, leadId, eventCode, pageIndex, pageSize, status, code, schemaName, refresh } = req.query || {}
  const p = { since, until, leadId, eventCode, status, pageIndex: Number(pageIndex) || undefined, pageSize: Number(pageSize) || undefined }
  try {
    if (mode === 'team_users') return res.status(200).json(await fetchTeamUsersMerged(creds))
    if (mode === 'team_groups') return res.status(200).json({ groups: aggregateTeamGroups(await fetchLeadSquaredTeamUsers(creds)) })
    if (mode === 'team_manual_save') return res.status(200).json(await saveTeamManual(req.body || req.query, me, creds))
    if (mode === 'team_manual_delete') return res.status(200).json(await deleteTeamManual((req.body && req.body.ls_email) || req.query.ls_email, me, creds))
    if (mode === 'team_manual_restore') return res.status(200).json(await restoreTeamManual((req.body && req.body.activity_id) || req.query.activity_id, me, creds))
    if (mode === 'team_user_detail') {
      const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean)
      const byId = {}
      ;(await fetchLeadSquaredTeamUsers(creds)).forEach(u => { byId[u.id] = u })
      return res.status(200).json({ details: await fetchLeadSquaredUserDetails(creds, ids, byId) })
    }
    if (mode === 'team_frapp_preview') return res.status(200).json(await buildFrappCoachList(creds))
    // team_frapp_push_auto is byte-identical to team_frapp_push -- same
    // function, same logging -- only the AUTH path differs (see the
    // x-lq-webhook-secret bypass below). Kept as one shared branch rather
    // than two, so there is only ever one place that can drift.
    if (mode === 'team_frapp_push' || mode === 'team_frapp_push_auto') return res.status(200).json(await frappPush(creds, me))
    if (mode === 'team_permission_templates') return res.status(200).json({ templates: await fetchLeadSquaredPermissionTemplates(creds) })
    if (mode === 'team_create_user') {
      const result = await createLeadSquaredUser(creds, req.body || {})
      // Per-row callers (the bulk-create loop) set skipActivityLog the same way
      // the existing bulk-import loop does, for the same reason: one aggregate
      // "create_users" row is what's worth showing in History for a 200-person
      // batch, not 200 individual entries -- the loop's own progress row already
      // carries done/failed/skipped.
      if (!(req.body && req.body.skipActivityLog)) {
        await logTeamActivity({
          type: 'create_user', label: (req.body && req.body.email) || result.id, target_email: (req.body && req.body.email) || null,
          detail: JSON.stringify({ id: result.id, role: req.body && req.body.role, templateApplied: result.templateApplied, templateError: result.templateError }),
          status: 'done', total: 1, done: 1,
        }, me).catch(() => {})
        // A single "Add User" (not one row of a bulk create) is a real,
        // immediate change -- explicit instruction: "user added -- should be
        // sent to frapp with our additional details like country". This is
        // the ONE case notifyTeamMappingConnectors was never wired into
        // before (bulk create already gets it, once per finished batch, via
        // updateTeamActivity). buildFrappCoachList reads LIVE from
        // LeadSquared on every push, so a brand-new Active person in an
        // eligible Sales Group is picked up in this exact push -- Virtual DID
        // included, self-healed automatically the same way any other new
        // joiner is (see buildFrappCoachList's autoHealMissingCoaches).
        await notifyTeamMappingConnectors({
          kind: 'create_user', label: (req.body && req.body.email) || result.id, target_email: (req.body && req.body.email) || null, by: me.email,
        }, creds).catch(() => {})
      }
      return res.status(200).json(result)
    }
    if (mode === 'team_centre_options') return res.status(200).json(await fetchTeamCentreOptions(creds))
    if (mode === 'opportunities') return res.status(200).json(await fetchLeadSquaredOpportunities(creds, p))
    if (mode === 'opportunity_meta') return res.status(200).json(await fetchLeadSquaredOpportunityMeta(creds, p))
    if (mode === 'activities') return res.status(200).json(await fetchLeadSquaredActivities(creds, p))
    if (mode === 'live_ql_metrics') return res.status(200).json(await fetchLiveQlMetrics(creds, { date: req.query.date }))
    if (mode === 'live_ql_opportunity_owners') return res.status(200).json({ rows: await fetchLiveQlOpportunityOwners(creds, String(req.query.ids || '').split(',').filter(Boolean)) })
    if (mode === 'not_attempted_opportunities') return res.status(200).json(await fetchNotAttemptedOpportunities(creds, { since: req.query.since || null, until: req.query.until || null, datePreset: req.query.datePreset || null }))
    if (mode === 'attempted_not_closed_opportunities') return res.status(200).json(await fetchAttemptedNotClosedOpportunities(creds, { since: req.query.since || null, until: req.query.until || null, datePreset: req.query.datePreset || null }))
    if (mode === 'disposition_status_lookup') {
      const channelKey = req.query.channel === 'ai' ? 'ai' : 'human'
      const ids = String(req.query.ids || '').split(',').filter(Boolean)
      return res.status(200).json({ map: await fetchDispositionStatusMap(creds, channelKey, ids) })
    }
    if (mode === 'attempt_count_lookup') {
      const channelKey = req.query.channel === 'ai' ? 'ai' : 'human'
      const ids = String(req.query.ids || '').split(',').filter(Boolean)
      return res.status(200).json({ map: await fetchAttemptCountMap(creds, channelKey, ids) })
    }
    if (mode === 'activity_types') return res.status(200).json(await fetchLeadSquaredActivityTypes(creds))
    if (mode === 'activity_schema') return res.status(200).json(await fetchLeadSquaredActivitySchema(creds, { code, refresh: refresh === '1' }))
    if (mode === 'activity_dropdown_options') return res.status(200).json(await fetchLeadSquaredDropdownOptions(creds, { code, schemaName }))
    if (mode === 'opportunity_schema') return res.status(200).json(await fetchLeadSquaredOpportunitySchema(creds, { code, refresh: refresh === '1' }))
    if (mode === 'lead_schema') return res.status(200).json(await fetchLeadSquaredLeadSchema(creds, { refresh: refresh === '1' }))
    if (mode === 'opportunity_detail') return res.status(200).json(await fetchLeadSquaredOpportunityDetail(creds, { opportunityId: req.query.opportunityId }))
    if (mode === 'opportunity_activities') return res.status(200).json(await fetchLeadSquaredOpportunityActivities(creds, { opportunityId: req.query.opportunityId }))
    if (mode === 'create_opportunity') {
      const body = req.body || {}
      let result = null, threw = null
      try { result = await captureLeadSquaredOpportunity(creds, body) }
      catch (e) { threw = String((e && e.message) || e) }
      const data = result && result.data
      // Classified off LeadSquared's own response shape, not guessed -- see
      // captureLeadSquaredOpportunity's comment for why Status:1 no longer throws. Status
      // alone is NOT a reliable failure signal -- confirmed live 2026-08-27: a request LeadSquared
      // genuinely rejected (MXInvalidInputException) came back with Status:0 and a populated
      // ExceptionMessage, which the Status===1-only check below used to read as a false "success".
      // A real ExceptionMessage/ExceptionType on the response means the request was rejected,
      // whatever the numeric Status says.
      const rejected = (data && data.Status === 1) || (data && (data.ExceptionMessage || data.ExceptionType))
      const status = threw ? 'failed' : rejected ? 'failed' : (data && data.ConflictedOpportunityId) ? 'duplicate' : 'success'
      // Awaited, not fire-and-forget -- Vercel can freeze/terminate the function the instant
      // the response is sent, so an un-awaited write here can silently never land (confirmed
      // live 2026-08-27: a real, successful direct-Update call produced zero History rows).
      await logOpportunityActivity({
        batch_label: body.batchLabel || null,
        batch_id: body.batchId || null,
        search_by_attr: body.searchByAttr, target_value: body.searchByValue, prospect_id: body.prospectId || null,
        event_code: body.eventCode != null ? String(body.eventCode) : null, overwrite_fields: !!body.overwriteFields,
        status,
        created_opportunity_id: data && data.CreatedOpportunityId, conflicted_opportunity_id: data && data.ConflictedOpportunityId,
        exception_message: threw || (data && data.ExceptionMessage),
        request_json: result ? JSON.stringify(result.requestBody) : JSON.stringify(body),
        response_json: data ? JSON.stringify(data) : null,
      }, me).catch(() => {})
      if (threw) return res.status(502).json({ error: threw })
      return res.status(200).json(data)
    }
    if (mode === 'update_opportunity_by_id') {
      const body = req.body || {}
      let result = null, threw = null
      try { result = await updateLeadSquaredOpportunity(creds, body) }
      catch (e) { threw = String((e && e.message) || e) }
      const data = result && result.data
      // Update's success shape is a STRING Status:"Success" (+ Message:{Id}), not Capture's
      // numeric 0/1/2 -- these are different endpoints, do not share a classifier.
      const ok = data && data.Status === 'Success'
      const status = threw ? 'failed' : ok ? 'success' : 'failed'
      // Awaited -- see the identical note on the create_opportunity branch above. This is
      // the exact call that was silently dropping every row before this fix.
      await logOpportunityActivity({
        batch_label: body.batchLabel || null,
        batch_id: body.batchId || null,
        search_by_attr: 'OpportunityID', target_value: body.opportunityId, prospect_id: null,
        event_code: body.eventCode != null ? String(body.eventCode) : null, overwrite_fields: false,
        status,
        created_opportunity_id: null, conflicted_opportunity_id: null,
        exception_message: threw || (data && (data.ExceptionMessage || (typeof data.Message === 'string' ? data.Message : null))),
        request_json: result ? JSON.stringify(result.requestBody) : JSON.stringify(body),
        response_json: data ? JSON.stringify(data) : null,
      }, me).catch(() => {})
      if (threw) return res.status(502).json({ error: threw })
      return res.status(200).json(data)
    }
    // Real LeadSquared USER-management field (org-chart reporting line), not one of
    // Quantum's own manual ASM/SM/SSM hierarchy fields on Team Mapping -- explicitly
    // asked to be a direct LeadSquared write, not a manual updation. Endpoint confirmed
    // against LeadSquared's own docs (UpdateReportingManagerInBulk, up to 100 users per
    // call) -- this call only ever sends one.
    if (mode === 'update_user_reporting_manager') {
      const body = req.body || {}
      const userEmail = String(body.userEmail || '').trim()
      const managerEmail = String(body.managerEmail || '').trim()
      if (!userEmail || !managerEmail) return res.status(400).json({ error: 'userEmail and managerEmail are both required.' })
      let user = null, manager = null, data = null, threw = null
      try {
        ;[user, manager] = await Promise.all([
          findLeadSquaredUserByEmail(creds, userEmail),
          findLeadSquaredUserByEmail(creds, managerEmail),
        ])
        if (!user) throw new Error(`No LeadSquared user found with email ${userEmail}`)
        if (!manager) throw new Error(`No LeadSquared user found with email ${managerEmail}`)
        data = await leadsquaredPost('/v2/UserManagement.svc/UpdateReportingManagerInBulk', creds, [
          { UserId: user.id, ManagerId: manager.id },
        ])
      } catch (e) { threw = String((e && e.message) || e) }
      const ok = !threw && data && data.Status === 'Success'
      if (threw) return res.status(502).json({ error: threw, user, manager })
      return res.status(200).json({ ok, user, manager, response: data })
    }
    // CSV/bulk sibling of the single-pair mode above. Every UNIQUE email across both
    // columns is resolved exactly once (a CSV commonly repeats the same manager email
    // dozens of times), paced in small concurrent chunks well under LeadSquared's own
    // documented rate ceiling for this account (25 calls/5sec on a different endpoint,
    // same account -- staying conservative here since this is a plain v2 read, not the
    // Async API). dryRun:true does the full resolve pass and reports exactly which
    // emails would fail BEFORE any write happens -- always run this first on a new CSV.
    // Real writes batch at LeadSquared's own documented cap of 100 UserId/ManagerId
    // pairs per UpdateReportingManagerInBulk call, and only ever include pairs that
    // resolved cleanly on both sides -- an unresolved row is skipped, not guessed at.
    if (mode === 'update_user_reporting_manager_bulk') {
      const body = req.body || {}
      const pairs = Array.isArray(body.pairs) ? body.pairs : []
      const dryRun = !!body.dryRun
      if (!pairs.length) return res.status(400).json({ error: 'pairs[] is required -- each {userEmail, managerEmail}.' })
      if (pairs.length > 500) return res.status(400).json({ error: 'Max 500 pairs per call.' })

      const uniqueEmails = Array.from(new Set(pairs.flatMap(p => [String(p.userEmail || '').trim(), String(p.managerEmail || '').trim()]).filter(Boolean)))
      const resolved = new Map() // lowercased email -> {id,name,email,active} | null
      const CHUNK = 8
      for (let i = 0; i < uniqueEmails.length; i += CHUNK) {
        const chunk = uniqueEmails.slice(i, i + CHUNK)
        const results = await Promise.all(chunk.map(async email => {
          try { return [email, await findLeadSquaredUserByEmail(creds, email)] }
          catch { return [email, null] }
        }))
        for (const [email, u] of results) resolved.set(email.toLowerCase(), u)
        if (i + CHUNK < uniqueEmails.length) await new Promise(r => setTimeout(r, 250))
      }

      const rows = pairs.map(p => {
        const userEmail = String(p.userEmail || '').trim()
        const managerEmail = String(p.managerEmail || '').trim()
        const user = resolved.get(userEmail.toLowerCase()) || null
        const manager = resolved.get(managerEmail.toLowerCase()) || null
        return { userEmail, managerEmail, user, manager, ok: !!(user && manager) }
      })
      const unresolved = rows.filter(r => !r.ok)

      if (dryRun) {
        return res.status(200).json({ dryRun: true, total: rows.length, uniqueEmails: uniqueEmails.length, resolvedCount: rows.length - unresolved.length, unresolvedCount: unresolved.length, unresolved })
      }

      const toWrite = rows.filter(r => r.ok)
      const batches = []
      for (let i = 0; i < toWrite.length; i += 100) {
        const batch = toWrite.slice(i, i + 100)
        let data = null, threw = null
        try {
          data = await leadsquaredPost('/v2/UserManagement.svc/UpdateReportingManagerInBulk', creds,
            batch.map(r => ({ UserId: r.user.id, ManagerId: r.manager.id })))
        } catch (e) { threw = String((e && e.message) || e) }
        batches.push({ size: batch.length, threw, response: data, ok: !threw && data && data.Status === 'Success' })
      }
      return res.status(200).json({ dryRun: false, total: rows.length, written: toWrite.length, skipped: unresolved.length, unresolved, batches })
    }
    return res.status(200).json(await fetchLeadSquaredLeads(creds, p)) // default: leads
  } catch (e) {
    return res.status(502).json({ error: String((e && e.message) || e) })
  }
}

// A caller-supplied date is interpolated straight into SQL below (BigQuery's
// REST query API has no bind-parameter support worth the extra round-trip for
// a single DATE literal) -- this strict YYYY-MM-DD check is what makes that
// safe, since anything that doesn't match this shape is rejected outright.
function isIsoDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) }

// Pure server-side aggregation over leverage_careers_daily -- for the
// Quantum Gazette's "Talent Mobility" section (see fetchB2CSnapshotForGazette
// above for the sibling function this mirrors). Reuses the exact keyset
// pagination the careers_leads mode already relies on (PostgREST's 1000-row
// response cap + the "order by the primary key or paging silently
// misbehaves" lesson this file has learned before), but sums totals inline
// instead of returning raw rows -- the Gazette needs three numbers per
// window, not a client-side chartable dataset.
async function fetchLeverageCareersRowsForGazette(since, until) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const cols = 'campaign,lead_date,total_leads,total_interested,won'
  const rows = []
  let cursor = null
  for (let guard = 0; guard < 2000; guard++) {
    let path = 'leverage_careers_v2_daily?select=' + encodeURIComponent(cols + ',row_key')
      + '&lead_date=gte.' + since + '&lead_date=lte.' + until
      + '&order=row_key.asc&limit=1000'
    if (cursor) path += '&row_key=gt.' + encodeURIComponent(cursor)
    const r = await supabaseAdmin(path)
    if (!r.ok) throw new Error('leverage_careers_v2_daily read failed: ' + (await r.text()).slice(0, 200))
    const page = await r.json()
    if (!Array.isArray(page) || page.length === 0) break
    rows.push(...page)
    if (page.length < 1000) break
    cursor = page[page.length - 1].row_key
  }
  return rows
}

function careersSumRows(rows) {
  const leads = rows.reduce((s, r) => s + (Number(r.total_leads) || 0), 0)
  const interested = rows.reduce((s, r) => s + (Number(r.total_interested) || 0), 0)
  const won = rows.reduce((s, r) => s + (Number(r.won) || 0), 0)
  return { leads, interested, won }
}

// ---------------------------------------------------------------------
// Full-fidelity Gazette data (2026-08-25 rebuild) -- replaces the earlier,
// much thinner LLM-tool-mediated snapshots above with direct, deterministic
// queries against the same overall_funnel_daily cache analyze_campaign_
// contribution already reads. The real design-proof edition (recovered from
// its Claude Artifact source, see CLAUDE.md) computed every number and table
// this way -- spend/QL/funnel-stage/channel/corridor/campaign rollups -- and
// only used prose for the headline/pull-quote/editor's-note text, never for
// a single figure. This section reproduces that split: numbers are always
// code, never the model's to transcribe.
async function fetchOverallFunnelRowsRange(since, until) {
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  const cols = 'campaign,source,date,leads,queued,total_ql,spend,apps,offers,deposits,raus'
  const rows = []
  let offset = 0
  for (let guard = 0; guard < 50; guard++) {
    const path = 'overall_funnel_daily?select=' + encodeURIComponent(cols)
      + '&date=gte.' + since + '&date=lte.' + until
    const r = await supabaseAdmin(path, { headers: { Range: offset + '-' + (offset + 999) } })
    if (!r.ok) throw new Error('overall_funnel_daily read failed: ' + (await r.text()).slice(0, 200))
    const page = await r.json()
    if (!Array.isArray(page) || page.length === 0) break
    rows.push(...page)
    if (page.length < 1000) break
    offset += 1000
  }
  return rows
}

const GAZ_PAID_SOURCES = ['Facebook', 'Google', 'Affiliate', 'Remarketing']
const GAZ_SR_APP_RATE = 0.09
const GAZ_SR_FEE = 350000

function gazSum(rows, key) { return rows.reduce((s, r) => s + (Number(r[key]) || 0), 0) }
function gazIsPaid(source) { return GAZ_PAID_SOURCES.includes((source || '').trim()) }

// Whole-account KPIs, paid-only for CPL/CPQL (matching the real edition's own
// footnote: "CPQL and CPL divide spend by paid-source leads and QLs only" --
// Total QL itself still includes free/earned channels).
function gazAccountTotals(rows, ex) {
  // CPL / CPQL follow the Overall dashboard exactly (2026-10-05): the numerator is spend
  // minus campaigns excluded for that metric (Settings > Cost-metric exclusions, per-pattern
  // scope), the denominator is leads / QLs from PAID SOURCES ONLY -- sources that had spend
  // in these rows -- minus the same excluded campaigns. This replaces the old fixed
  // Facebook / Google / Affiliate / Remarketing list and the all-source numerator.
  const spendSources = new Set(rows.filter(r => (Number(r.spend) || 0) > 0).map(r => r.source))
  const paid = rows.filter(r => spendSources.has(r.source))
  const spend = gazSum(rows, 'spend')
  const totalQL = gazSum(rows, 'total_ql')
  const paidLeads = gazSum(paid.filter(r => !ex.cpl(r.campaign)), 'leads')
  const paidQL = gazSum(paid.filter(r => !ex.cpql(r.campaign)), 'total_ql')
  const cplSpend = gazSum(rows.filter(r => !ex.cpl(r.campaign)), 'spend')
  const cpqlSpend = gazSum(rows.filter(r => !ex.cpql(r.campaign)), 'spend')
  const apps = gazSum(rows, 'apps'), offers = gazSum(rows, 'offers'), deposits = gazSum(rows, 'deposits')
  return {
    spend, totalQL, paidLeads, paidQL, apps, offers, deposits,
    cpql: paidQL > 0 && cpqlSpend > 0 ? Math.round(cpqlSpend / paidQL) : null,
    cpl: paidLeads > 0 && cplSpend > 0 ? Math.round(cplSpend / paidLeads) : null,
    estSrRevenue: Math.round(apps * GAZ_SR_APP_RATE * GAZ_SR_FEE),
    freeQL: totalQL - paidQL,
  }
}

// Stage-by-stage funnel, both periods, plus "% of prior stage" for each.
function gazFunnelStages(nowRows, prevRows) {
  const stage = (rows, key) => gazSum(rows, key)
  const nowLeads = stage(nowRows, 'leads'), prevLeads = stage(prevRows, 'leads')
  const nowQueued = stage(nowRows, 'queued'), prevQueued = stage(prevRows, 'queued')
  const nowQL = stage(nowRows, 'total_ql'), prevQL = stage(prevRows, 'total_ql')
  const nowApps = stage(nowRows, 'apps'), prevApps = stage(prevRows, 'apps')
  const nowOffers = stage(nowRows, 'offers'), prevOffers = stage(prevRows, 'offers')
  const nowDeposits = stage(nowRows, 'deposits'), prevDeposits = stage(prevRows, 'deposits')
  const pct = (a, b) => b > 0 ? (a / b) * 100 : null
  return [
    { label: 'Total Leads', now: nowLeads, prev: prevLeads, ofPrior: null },
    { label: 'Queued for Qualification', now: nowQueued, prev: prevQueued, ofPrior: 'of Leads', nowPct: pct(nowQueued, nowLeads), prevPct: pct(prevQueued, prevLeads) },
    { label: 'Qualified (Total QL)', now: nowQL, prev: prevQL, ofPrior: 'of Queued', nowPct: pct(nowQL, nowQueued), prevPct: pct(prevQL, prevQueued) },
    { label: 'Applications', now: nowApps, prev: prevApps, ofPrior: 'of QLs', nowPct: pct(nowApps, nowQL), prevPct: pct(prevApps, prevQL) },
    { label: 'Offers', now: nowOffers, prev: prevOffers, ofPrior: 'of Apps', nowPct: pct(nowOffers, nowApps), prevPct: pct(prevOffers, prevApps) },
    { label: 'Deposits', now: nowDeposits, prev: prevDeposits, ofPrior: 'of Offers', nowPct: pct(nowDeposits, nowOffers), prevPct: pct(prevDeposits, prevOffers) },
  ]
}

// Day-by-day QL + spend series for the current period only (the chart is
// always "this period", never a comparison).
function gazDaySeries(rows) {
  const byDate = {}
  rows.forEach(r => {
    const d = r.date
    if (!d) return
    const e = byDate[d] || (byDate[d] = { date: d, totalQL: 0, spend: 0 })
    e.totalQL += Number(r.total_ql) || 0
    e.spend += Number(r.spend) || 0
  })
  return Object.values(byDate).sort((a, b) => a.date < b.date ? -1 : 1)
}

// Per-channel rollup (raw source strings, matching the real edition's own
// "Facebook/Google/Affiliate/Remarketing" + "Organic/Referral/Others/Bing"
// vocabulary -- deliberately NOT mapChannel()'s coarser Meta Ads/Google Ads
// labels, since the Gazette names the literal sheet source).
function gazChannelTable(nowRows, prevRows, ex) {
  // spend / totalQL stay the real volume totals; cqSpend / cqQL are the CPQL basis -- the same
  // rows minus campaigns excluded from CPQL (Settings > Cost-metric exclusions), so a channel's
  // CPQL matches the dashboard's source row without understating its spend or QLs.
  const bySource = (rows) => {
    const m = {}
    rows.forEach(r => {
      const s = (r.source || 'Other').trim() || 'Other'
      const e = m[s] || (m[s] = { source: s, spend: 0, totalQL: 0, cqSpend: 0, cqQL: 0 })
      const sp = Number(r.spend) || 0, ql = Number(r.total_ql) || 0
      e.spend += sp
      e.totalQL += ql
      if (!ex.cpql(r.campaign)) { e.cqSpend += sp; e.cqQL += ql }
    })
    return m
  }
  const now = bySource(nowRows), prev = bySource(prevRows)
  const allSources = new Set([...Object.keys(now), ...Object.keys(prev)])
  const rows = Array.from(allSources).map(s => {
    const n = now[s] || { spend: 0, totalQL: 0, cqSpend: 0, cqQL: 0 }
    const p = prev[s] || { spend: 0, totalQL: 0, cqSpend: 0, cqQL: 0 }
    return {
      source: s, spend: n.spend, totalQL: n.totalQL,
      cpql: n.cqQL > 0 && n.cqSpend > 0 ? Math.round(n.cqSpend / n.cqQL) : null,
      spendChange: pctChangeSafe(n.spend, p.spend),
      qlChange: pctChangeSafe(n.totalQL, p.totalQL),
      cpqlChange: pctChangeSafe(n.cqQL > 0 && n.cqSpend > 0 ? n.cqSpend / n.cqQL : null, p.cqQL > 0 && p.cqSpend > 0 ? p.cqSpend / p.cqQL : null),
    }
  })
  const paidRows = rows.filter(r => gazIsPaid(r.source)).sort((a, b) => b.spend - a.spend)
  const freeRows = rows.filter(r => !gazIsPaid(r.source))
  return { paid: paidRows, free: freeRows }
}
function pctChangeSafe(now, was) {
  if (now == null || was == null) return null
  if (was === 0) return now > 0 ? 100 : null
  return ((now - was) / Math.abs(was)) * 100
}

// Per-corridor rollup via the same corridor classifier the Overall dashboard
// and every Slack report already use -- see shared/corridors.mjs for why this
// is a literal copy of src/lib/corridors.js's rules rather than importing
// that file directly (it's a plain .js with no "type":"module" scoping, so a
// dynamic import from this CommonJS-bundled handler would try to parse its
// `export` syntax as CommonJS and fail).
async function gazCorridorTable(nowRows, prevRows, ex) {
  const { corridorLabelForName } = await import('../shared/corridors.mjs')
  const byCorridor = (rows) => {
    const m = {}
    // Dashboard corridor rows divide by PAID-source QLs only (sources that had spend).
    const spendSources = new Set(rows.filter(r => (Number(r.spend) || 0) > 0).map(r => r.source))
    rows.forEach(r => {
      const c = corridorLabelForName(r.campaign) || 'Unclassified'
      const e = m[c] || (m[c] = { corridor: c, spend: 0, totalQL: 0, cqSpend: 0, cqQL: 0 })
      const sp = Number(r.spend) || 0, ql = Number(r.total_ql) || 0
      e.spend += sp
      e.totalQL += ql
      if (!ex.cpql(r.campaign)) { e.cqSpend += sp; if (spendSources.has(r.source)) e.cqQL += ql } // CPQL basis only; volume stays raw
    })
    return m
  }
  const now = byCorridor(nowRows), prev = byCorridor(prevRows)
  const all = new Set([...Object.keys(now), ...Object.keys(prev)])
  return Array.from(all).map(c => {
    const n = now[c] || { spend: 0, totalQL: 0, cqSpend: 0, cqQL: 0 }
    const p = prev[c] || { spend: 0, totalQL: 0, cqSpend: 0, cqQL: 0 }
    return {
      corridor: c, spend: n.spend, totalQL: n.totalQL,
      cpql: n.cqQL > 0 && n.cqSpend > 0 ? Math.round(n.cqSpend / n.cqQL) : null,
      cpqlChange: pctChangeSafe(n.cqQL > 0 && n.cqSpend > 0 ? n.cqSpend / n.cqQL : null, p.cqQL > 0 && p.cqSpend > 0 ? p.cqSpend / p.cqQL : null),
    }
  }).sort((a, b) => b.spend - a.spend)
}

// Campaign-level ledger: every campaign with >=25 QL and real spend, ranked
// by CPQL -- the real edition's own "Campaign Ledger" cut. NON_QUALIFIED_
// CORRIDORS mirrors the real edition's own carve-out (IVY100/MBBS leads are
// never sent for qualification, so a CPQL for them measures the wrong thing).
const GAZ_NON_QUALIFIED_CORRIDORS = new Set(['MBBS (India source)', 'IVY100'])
async function gazCampaignLedger(nowRows, ex) {
  const { corridorLabelForName } = await import('../shared/corridors.mjs')
  const byCampaign = {}
  nowRows.forEach(r => {
    const c = (r.campaign || '').trim()
    if (!c) return
    const e = byCampaign[c] || (byCampaign[c] = { campaign: c, source: r.source, corridor: corridorLabelForName(c) || 'Unclassified', spend: 0, totalQL: 0 })
    e.spend += Number(r.spend) || 0
    e.totalQL += Number(r.total_ql) || 0
  })
  const all = Object.values(byCampaign)
  // Left out of the ranking: the hard-coded never-qualified corridors above PLUS any campaign
  // matching the admin's cost-metric exclusion patterns (Settings), so the Gazette agrees
  // with the dashboard about which campaigns CPQL is not meant to judge.
  const isOut = c => GAZ_NON_QUALIFIED_CORRIDORS.has(c.corridor) || ex.cpql(c.campaign)
  const excluded = all.filter(isOut)
  const ranked = all
    .filter(c => c.totalQL >= 25 && c.spend > 0 && !isOut(c))
    .map(c => ({ ...c, cpql: Math.round(c.spend / c.totalQL) }))
    .sort((a, b) => a.cpql - b.cpql)
  return {
    ranked,
    excludedSpend: gazSum(excluded, 'spend'),
    excludedQL: gazSum(excluded, 'totalQL'),
    excludedCount: excluded.length,
  }
}

export async function fetchMarketingGazetteData({ since, until, prevSince, prevUntil }) {
  const [nowRows, prevRows] = await Promise.all([
    fetchOverallFunnelRowsRange(since, until),
    fetchOverallFunnelRowsRange(prevSince, prevUntil),
  ])
  // Cost-metric exclusions (same rule + same shared module as the Overall dashboard).
  const { isCostExcludedCampaign, isCplCostExcludedCampaign } = await import('../shared/costExclusions.mjs')
  let exclPatterns = []
  try {
    const { supabaseAdmin } = await import('../lib/auth.mjs')
    const pr = await supabaseAdmin('app_preferences?key=eq.cost_excluded_campaign_patterns&select=value')
    if (pr.ok) { const j = await pr.json(); if (Array.isArray(j[0] && j[0].value)) exclPatterns = j[0].value }
  } catch (_) { /* no patterns -> raw figures */ }
  const ex = {
    cpql: c => isCostExcludedCampaign(c, exclPatterns),
    cpl: c => isCplCostExcludedCampaign(c, exclPatterns),
    patterns: exclPatterns,
  }
  const [corridors, ledger] = await Promise.all([gazCorridorTable(nowRows, prevRows, ex), gazCampaignLedger(nowRows, ex)])
  return {
    since, until, prevSince, prevUntil,
    totals: { now: gazAccountTotals(nowRows, ex), prev: gazAccountTotals(prevRows, ex) },
    stages: gazFunnelStages(nowRows, prevRows),
    daySeries: gazDaySeries(nowRows),
    channels: gazChannelTable(nowRows, prevRows, ex),
    corridors,
    ledger,
  }
}

export async function fetchCareersSnapshotForGazette() {
  const today = new Date()
  const iso = d => d.toISOString().slice(0, 10)
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1)
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1)
  const prevMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1)
  const prevMonthEnd = new Date(today.getFullYear(), today.getMonth(), 0)
  const [mtdRows, prevMonthRows] = await Promise.all([
    fetchLeverageCareersRowsForGazette(iso(monthStart), iso(yesterday)),
    fetchLeverageCareersRowsForGazette(iso(prevMonthStart), iso(prevMonthEnd)),
  ])
  const lastDayRows = mtdRows.filter(r => r.lead_date === iso(yesterday))
  return {
    lastDay: { ...careersSumRows(lastDayRows), date: iso(yesterday) },
    mtd: { ...careersSumRows(mtdRows), from: iso(monthStart), to: iso(yesterday) },
    priorMonth: { ...careersSumRows(prevMonthRows), from: iso(prevMonthStart), to: iso(prevMonthEnd) },
  }
}

// Full-fidelity Talent Mobility Gazette data (2026-08-25 rebuild) -- adds a
// day-by-day series (for the chart) and a campaign table on top of the
// leads/interested/won snapshot above. Ranked by CRM LEADS, not spend: unlike
// the real edition's own "Campaigns Ranked by Spend" table, this cache has no
// spend column at all (leverage_careers_daily is CRM-only -- spend only
// exists client-side on the dashboard, pro-rata-allocated from a live Meta
// fetch matched by ad name). Reproducing that exact join server-side is a
// real, separate build (a live Meta Insights call + name-matching), not
// attempted here -- flagged rather than faked with a placeholder number.
export async function fetchCareersGazetteData({ since, until, prevSince, prevUntil }) {
  const [nowRows, prevRows] = await Promise.all([
    fetchLeverageCareersRowsForGazette(since, until),
    fetchLeverageCareersRowsForGazette(prevSince, prevUntil),
  ])
  const byDate = {}
  nowRows.forEach(r => {
    const d = r.lead_date
    if (!d) return
    const e = byDate[d] || (byDate[d] = { date: d, leads: 0, interested: 0, won: 0 })
    e.leads += Number(r.total_leads) || 0
    e.interested += Number(r.total_interested) || 0
    e.won += Number(r.won) || 0
  })
  const daySeries = Object.values(byDate).sort((a, b) => a.date < b.date ? -1 : 1)
  const byCampaign = {}
  nowRows.forEach(r => {
    const c = (r.campaign || '').trim()
    if (!c) return
    const e = byCampaign[c] || (byCampaign[c] = { campaign: c, leads: 0, interested: 0, won: 0 })
    e.leads += Number(r.total_leads) || 0
    e.interested += Number(r.total_interested) || 0
    e.won += Number(r.won) || 0
  })
  const campaigns = Object.values(byCampaign).filter(c => c.leads > 0).sort((a, b) => b.leads - a.leads).slice(0, 10)
  return {
    since, until, prevSince, prevUntil,
    now: careersSumRows(nowRows), prev: careersSumRows(prevRows),
    daySeries, campaigns,
  }
}

// Fixed, non-editable query behind the Leverage Careers cache. As of
// 2026-08-24 its ONLY caller is the careers_sync cron further down -- it runs
// 3x/day and writes its result into leverage_careers_daily. Nothing a user does
// in the browser reaches this SQL, or BigQuery, any more.
// Grain is (day, campaign): career_campaign_name is the LeadSquared/BigQuery
// field carrying the literal Meta ad name (confirmed 1:1 with Campaign_Name /
// lead_First_Campaign_name on this table), joined to the frontend's day-level
// Meta ad insights by exact name match -- this is what makes Trend/Compare/the
// Campaign|Month|Day table groupings possible without a second query shape.
// total_interested and won mirror the 'leverage_careers' saved query in the
// BigQuery Console (Settings > Data) as of 2026-08-13 -- ever_got_interested
// is the real interest flag (opp_stage_leverage_careers was the old, looser
// one this replaces), opp_status LIKE '%won%' is new. Date range stays
// page-driven (since/until from the request), unlike that saved query's own
// fixed '> 2025-12-31' floor.
// Mirrors the "Careerv2" saved query in Settings > Data > BigQuery Console
// (2026-10-05): the Leverage Careers page no longer reads Meta at all -- spend,
// leads, interested and won all come from leverage_direct.mis_marketing_career.
// The saved query is a plain row read; this adds GROUP BY + SUM over the four
// dimensions so (lead_date, source, sub_source, campaign) is a unique key for
// the Supabase cache even if the source table carries several rows per key.
// Keep the source CASE and the '> 2024-12-31' floor in step with the saved
// query -- this copy cannot see edits made in the Console.
const CAREERS_V2_SQL = `SELECT
  FORMAT_DATE('%Y-%m-%d', DATE(date_of_transaction)) AS lead_date,
  CASE
    WHEN LOWER(source) IN ('affiliate partner') THEN 'Affiliate'
    WHEN LOWER(source) IN ('content+brand', 'branding') THEN 'Organic'
    WHEN LOWER(source) IN ('lead source na', 'others', 'offline') THEN 'Others'
    ELSE source
  END AS source,
  sub_source,
  career_campaign_name AS campaign,
  SUM(opp_funnel) AS total_leads,
  SUM(ever_interested_funnel) AS total_interested,
  SUM(won_funnel) AS won,
  SUM(won_snapshot) AS won_snapshot,
  SUM(total_spends) AS spend
FROM \`leverage_direct.mis_marketing_career\`
WHERE DATE(date_of_transaction) > '2024-12-31'
GROUP BY 1, 2, 3, 4
ORDER BY lead_date, campaign`

function careersLeadsSql(since, until) {
  const clauses = ["career_campaign_name IS NOT NULL", "career_campaign_name != ''"]
  if (isIsoDate(since)) clauses.push(`DATE(opp_created_on) >= '${since}'`)
  if (isIsoDate(until)) clauses.push(`DATE(opp_created_on) <= '${until}'`)
  return `SELECT
  career_campaign_name AS campaign,
  DATE(opp_created_on) AS lead_date,
  IFNULL(NULLIF(TRIM(career_channel_source), ''), 'Unknown') AS source,
  IFNULL(NULLIF(TRIM(career_contacts_channel), ''), 'Unknown') AS channel,
  COUNT(prospectid) AS total_leads,
  COUNT(CASE WHEN LOWER(ever_got_interested) = 'yes' THEN prospectid END) AS total_interested,
  COUNT(CASE WHEN LOWER(opp_status) LIKE '%won%' THEN prospectid END) AS won
FROM \`leverage_direct.lsq_careers_opprtunities\`
WHERE ${clauses.join(' AND ')}
GROUP BY 1, 2, 3, 4
ORDER BY lead_date, campaign`
}

// Verbatim from Settings > Data > BigQuery Console's "Apps" saved query
// (added 2026-09-02) -- no since/until parameterization at all, the query's
// own WHERE floor is fixed at opportunity_created_date > '2025-12-31'. One
// row per application (not date-bucketed like Overall/Careers), joining
// direct_monthly_apps against the enrolled-students funnel and a
// dedup'd-to-latest-opportunity slice of source_attribution_v3.
// Mirrors Settings > Data > BigQuery Console's "appv2" saved query, with one
// deliberate change: the original also LEFT JOINs leverage_direct.
// coach_referral_intake_funnel but selects none of its columns. Verified live
// before dropping it (2026-09-07): that table has 2,595 rows for only 2,480
// distinct user_id_uuid -- 115 users with more than one row -- so the join,
// as saved, can genuinely fan a dma row out into duplicates for any of those
// users. row_key's own ordinal disambiguator (below) only stops those
// duplicates from COLLIDING in Supabase; it does nothing to stop them being
// double-counted in KPIs/charts once synced. Since nothing downstream ever
// reads a column from that join, removing it is a straight correctness fix,
// not a judgment call -- if a future revision of appv2 actually needs a real
// column from coach_referral_intake_funnel, the join has to come back
// filtered down to one row per user_id_uuid (e.g. its own ROW_NUMBER() dedup,
// same pattern as v1/v3 below) rather than joined unfiltered.
// First_App_Submitted_At is new -- a real ISO date, not just the two derived
// display strings the original query has -- so the app can filter on it
// directly instead of re-parsing 'DD-Mon-YY' back into a Date.
const APPS_SQL = `WITH v1 AS (
 SELECT *,
 ROW_NUMBER() OVER (PARTITION BY prospectid ORDER BY opportunity_created_date DESC) AS r_num
 FROM \`leverage_direct.source_attribution_v3\`
),
v3 AS (

 SELECT * FROM v1 WHERE r_num = 1
)
SELECT
 dma.user_id_uuid,
 dma.destination_country,
 dma.destination_country_group,
 dma.destination_country_original,
 dma.intake_category,
 dma.intake_date,
 dma.school_name,
 dma.course_name,
 FORMAT_DATE('%Y-%m-%d', DATE(dma.first_app_submitted_at)) AS First_App_Submitted_At,
 FORMAT_DATE("%b'%y", DATE(dma.first_app_submitted_at)) AS First_App_Month,
 FORMAT_DATE('%d-%b-%y', DATE(dma.first_app_submitted_at)) AS First_App_Date,
 v2.prospect_id,
 v3.opportunity_id,
 -- Source and campaign use the SAME rules as the Overall query (OVERALL_BQ_SQL), applied to
 -- v3.source (same labels as Overall's source_1) and v3.opp_first_campaign_name. 2026-10-10.
 CASE
 WHEN LOWER(v3.source) = 'branding'
 OR STARTS_WITH(LOWER(v3.opp_first_campaign_name), 'tof_youtube')
 OR STARTS_WITH(LOWER(v3.opp_first_campaign_name), 'branding_')
 OR STARTS_WITH(LOWER(v3.opp_first_campaign_name), 'organic_branding') THEN 'Branding'
 WHEN STARTS_WITH(LOWER(v3.opp_first_campaign_name), 'remarketing_')
 AND LOWER(v3.source) IN ('lead source na', 'others', 'offline') THEN 'Remarketing'
 WHEN STARTS_WITH(LOWER(v3.opp_first_campaign_name), 'pmx_fb')
 AND LOWER(v3.source) IN ('lead source na', 'others', 'offline') THEN 'Facebook'
 WHEN LOWER(v3.source) IN ('affiliate partner') THEN 'Affiliate'
 WHEN LOWER(v3.source) IN ('content+brand') THEN 'Organic'
 WHEN LOWER(v3.source) IN ('lead source na', 'others', 'offline') THEN 'Others'
 ELSE v3.source
 END AS source,
 case when v3.Country2 in ('UK','Canada','USA','Australia','New Zealand','Dubai','France (Private)','Germany (Private)','Ireland','Nigeria','Italy (Private)','Malta') then 'SR' else 'AC' END AS Vertical,
 v3.country2,
 case when v3.last_disposition_from_futwork is not null then 'Human_QL' else 'Floor' END as Futwork_Human,
 case when v3.last_disposition_ai_futwork is not null then 'AI_QL' else 'Floor' END as Futwork_AI,
 v3.sub_source,
 CASE LOWER(TRIM(v3.opp_first_campaign_name))
 WHEN 'study-abroad-consultant-mbbs' THEN 'PMX_Search_Study_MBBS_call'
 WHEN 'study-abroad-consultant-dubai' THEN 'PMX_Search_Study_Dubai_call'
 ELSE CASE WHEN STARTS_WITH(LOWER(TRIM(v3.opp_first_campaign_name)), 'study-abroad-consultant') THEN 'PMX_Search_Study_Abroad_All_call' ELSE v3.opp_first_campaign_name END
 END AS opp_first_campaign_name,
FROM
 \`leverage_direct.direct_monthly_apps\` dma
LEFT JOIN
 \`leverage_direct.enrolled_students_funnel_v2\` v2 ON dma.user_id_uuid = v2.user_id_uuid
LEFT JOIN
 v3 ON v2.prospect_id = v3.prospectid
WHERE
 date(dma.first_app_submitted_at) > '2022-12-31' ;`

// The saved query named "Overall", copied verbatim from the BigQuery Console
// (same text .github/workflows/overall-bq-sync.yml's standalone Python script
// already used -- ported here so cron-job.org can trigger this by hitting a
// URL instead of relying on GitHub Actions' own scheduler, which -- see that
// workflow's own history -- silently drops scheduled runs on a repo without
// constant traffic rather than just running them late). If the saved query is
// ever edited again in the Console, edit this too; the schema guard below
// fails loudly on a changed column list but cannot see a changed WHERE.
const OVERALL_BQ_SQL = `
SELECT
    FORMAT_DATE('%d-%b-%Y', DATE(date_of_transaction)) AS lead_date,
    FORMAT_DATE("%B'%Y", DATE(date_of_transaction)) AS month,
    CASE
        -- 2026-10-09 source fixes. Rules run top to bottom and the first match wins.
        -- 1) Branding is its own Source and is never counted as Organic: raw 'branding',
        --    the TOF_YouTube awareness campaigns (they sat under Google) and branding_ /
        --    organic_branding campaign names.
        WHEN LOWER(source_1) = 'branding'
          OR STARTS_WITH(LOWER(campaign_name), 'tof_youtube')
          OR STARTS_WITH(LOWER(campaign_name), 'branding_')
          OR STARTS_WITH(LOWER(campaign_name), 'organic_branding') THEN 'Branding'
        -- 2) Remarketing_* campaigns that arrive tagged as an offline / unpaid source.
        --    Only rows that would otherwise land in Others are moved, never a paid source.
        WHEN STARTS_WITH(LOWER(campaign_name), 'remarketing_')
         AND LOWER(source_1) IN ('lead source na', 'others', 'offline') THEN 'Remarketing'
        -- 3) Paid Facebook (PMX_FB_*) campaigns that arrive tagged as an offline / unpaid source.
        WHEN STARTS_WITH(LOWER(campaign_name), 'pmx_fb')
         AND LOWER(source_1) IN ('lead source na', 'others', 'offline') THEN 'Facebook'
        -- Existing mapping, unchanged except that 'branding' no longer maps to Organic.
        WHEN LOWER(source_1) IN ('affiliate partner') THEN 'Affiliate'
        WHEN LOWER(source_1) IN ('content+brand') THEN 'Organic'
        WHEN LOWER(source_1) IN ('lead source na', 'others', 'offline') THEN 'Others'
        ELSE source_1
    END AS Source,
    sub_source_updated AS Sub_Source,
    CASE LOWER(TRIM(campaign_name))
      WHEN 'study-abroad-consultant-mbbs' THEN 'PMX_Search_Study_MBBS_call'
      WHEN 'study-abroad-consultant-dubai' THEN 'PMX_Search_Study_Dubai_call'
      -- every other study-abroad-consultant* variant (v1/slot-booking, v2, delhi, delhi-2, nigeria, germany ...)
      ELSE CASE WHEN STARTS_WITH(LOWER(TRIM(campaign_name)), 'study-abroad-consultant') THEN 'PMX_Search_Study_Abroad_All_call' ELSE campaign_name END
    END AS campaign_name,
    count_opps AS \`Total Leads Generated\`,
    floor_queued,
    fut_human_queued AS \`Queued on Futwork Human\`,
    fut_ai_queued AS \`Queued on Futwork AI\`,
    superbot_queued AS \`Queued on Superbot\`,
    count_fut_ql_snapshot AS \`Futwork Human QL\`,
    count_fut_ai_ql_snapshot AS \`Futwork AI QL\`,
    count_sup_ql_snapshot AS \`Superbot AI QL\`,
    total_spends AS \`Total_Spends\`,
    count_stus_snapshot AS \`Total Apps\`,
    count_offer_snapshot AS \`Total Offers\`,
    count_deposit_snapshot AS \`Total Deposits\`,
    count_rau_snapshot AS \`Total RAUs\`
FROM \`chatbot_marketing.marketing_table_v1\`
WHERE DATE(date_of_transaction) > '2024-12-31'
`

const OVERALL_BQ_EXPECTED_FIELDS = [
  'lead_date', 'month', 'Source', 'Sub_Source', 'campaign_name',
  'Total Leads Generated', 'floor_queued',
  'Queued on Futwork Human', 'Queued on Futwork AI', 'Queued on Superbot',
  'Futwork Human QL', 'Futwork AI QL', 'Superbot AI QL',
  'Total_Spends',
  'Total Apps', 'Total Offers', 'Total Deposits', 'Total RAUs',
]

const OVERALL_BQ_MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 }
function overallBqIsoDate(s) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(s || '').trim())
  if (!m) return null
  const mo = OVERALL_BQ_MONTHS[m[2].toLowerCase()]
  if (!mo) return null
  return m[3] + '-' + String(mo).padStart(2, '0') + '-' + m[1].padStart(2, '0')
}
// NULL-safe key part -- a real NULL campaign_name (673 observed on
// 2026-08-05) must not collide with the literal string 'None'/'null'.
function overallBqKeypart(x) { return x == null ? '\x00NULL' : String(x) }

// ~380k records at 500/batch is ~760 round trips -- one at a time, that alone
// blew well past this function's 60s maxDuration (confirmed live 2026-09-05:
// the request never got a response back, and something -- Vercel's own edge
// layer, or the caller's transport -- silently retried it three times while
// it was still mid-flight, each with its own sync_id, racing on the same
// table). 16-at-a-time cuts ~760 sequential round trips to ~48 parallel
// rounds, comfortably inside budget.
async function upsertBatchesConcurrent(supabaseAdmin, table, records, batchSize, concurrency) {
  const batches = []
  for (let i = 0; i < records.length; i += batchSize) batches.push(records.slice(i, i + batchSize))
  for (let i = 0; i < batches.length; i += concurrency) {
    const slice = batches.slice(i, i + concurrency)
    // Each batch gets its own retry-with-backoff -- a transient Postgres
    // statement-timeout under lock contention (confirmed live, see
    // overall_bq_sync's own comment) shouldn't fail the whole sync on its
    // first bad round.
    const results = await Promise.all(slice.map(async (batch, j) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const r = await supabaseAdmin(table, {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(batch),
        })
        if (r.ok) return { ok: true }
        if (attempt === 2) return { ok: false, detail: await r.text(), batchIndex: i + j }
        await new Promise(res2 => setTimeout(res2, 1000 * (attempt + 1)))
      }
    }))
    for (const r of results) {
      if (!r.ok) throw new Error('Supabase upsert failed (batch ' + r.batchIndex + ' of ' + batches.length + '): ' + r.detail)
    }
  }
}

// ---------------------------------------------------------------------------
// Coach NPS (Quantum page /dashboard/coach-nps)
//
// Source: leverage_direct.call_nps = PRE-sales call-level NPS ratings (one row per
// rating: coach_email, rating 0-10, student_id_uuid, call_id, call_type...). The
// post-sales table doesn't exist yet -- `stage` is part of the Supabase primary key
// so it can be loaded into the same table later without touching anything else.
//
// call_nps_sync mirrors a trailing window of it into call_nps_feed (idempotent upsert
// on (stage,id); rows are never pruned -- ratings are immutable history). Default
// window is the last 3 IST days, so a daily run is cheap; pass since/until to backfill.
// Dates are IST (rated_at is UTC in BigQuery).
// ---------------------------------------------------------------------------
function callNpsSql(since, until) {
  // since/until are validated YYYY-MM-DD by the caller (isIsoDate) before reaching here.
  return `SELECT
  id,
  FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', rated_at) AS rated_at,
  FORMAT_DATE('%Y-%m-%d', DATE(rated_at, 'Asia/Kolkata')) AS rated_date,
  LOWER(TRIM(coach_email)) AS coach_email,
  coach_name,
  coach_id,
  rating,
  COALESCE(NULLIF(student_id_uuid, ''), prospect_id) AS student_id,
  prospect_id,
  opportunity_id,
  call_id,
  call_type,
  call_status,
  source,
  duration,
  review,
  rating_url
FROM \`leverage_direct.call_nps\`
WHERE DATE(rated_at, 'Asia/Kolkata') BETWEEN DATE '${since}' AND DATE '${until}'
  AND rating IS NOT NULL
  AND coach_email IS NOT NULL AND TRIM(coach_email) != ''
QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY _sdc_sequence DESC) = 1`
}

function istDateOffset(days) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400000)
  return d.toISOString().slice(0, 10)
}

// Who can see whose ratings, derived from Team Mapping (team_mapping_manual):
// a person sees their own ratings, plus every coach whose asm_sm_email (manager) or
// ssm_email (senior manager) is them. Admins see everyone. Anyone not in Team Mapping
// still sees their own ratings (if they are a coach in call_nps) and nothing else --
// never "everyone" by default.
async function resolveCoachNpsScope(me, supabaseAdmin) {
  const email = String(me.email || '').trim().toLowerCase()
  const r = await supabaseAdmin('team_mapping_manual?select=ls_email,asm_sm,asm_sm_email,ssm,ssm_email&limit=5000')
  const rows = r.ok ? await r.json() : []
  const team = {}
  for (const x of rows) {
    const e = String(x.ls_email || '').trim().toLowerCase()
    if (!e) continue
    team[e] = {
      manager: x.asm_sm || null, managerEmail: String(x.asm_sm_email || '').trim().toLowerCase() || null,
      ssm: x.ssm || null, ssmEmail: String(x.ssm_email || '').trim().toLowerCase() || null,
    }
  }
  if (me.role === 'admin') return { level: 'admin', emails: null, team }
  const mine = new Set([email])
  let isManager = false, isSsm = false
  for (const [e, t] of Object.entries(team)) {
    if (t.managerEmail === email) { mine.add(e); isManager = true }
    if (t.ssmEmail === email) { mine.add(e); isSsm = true }
  }
  return { level: isSsm ? 'ssm' : isManager ? 'manager' : 'coach', emails: [...mine], team }
}

async function handleCoachNps(req, res, me) {
  const { canAccessDashboard, supabaseAdmin } = await import('../lib/auth.mjs')
  if (!canAccessDashboard(me.role, 'coach_nps')) return res.status(403).json({ error: 'Forbidden' })
  const q = req.query || {}
  const from = isIsoDate(q.from) ? q.from : istDateOffset(-29)
  const to = isIsoDate(q.to) ? q.to : istDateOffset(0)
  try {
    const scope = await resolveCoachNpsScope(me, supabaseAdmin)
    let emails = scope.emails
    const coach = q.coach ? String(q.coach).trim().toLowerCase() : null
    if (coach) {
      // Drill-down into one coach: must be inside the caller's own scope.
      if (emails && !emails.includes(coach)) return res.status(403).json({ error: 'That coach is outside your access.' })
      emails = [coach]
    }
    // Rating-level rows (newest first) for the coach drawer / day panel. Same access scope as the
    // summary: only coaches the caller may see. No student ids leave the server.
    if (q.ratings) {
      const maxR = Number.isFinite(Number(q.max_rating)) ? Math.min(10, Math.max(0, Number(q.max_rating))) : 10
      let path = 'call_nps_feed?select=rated_at,rated_date,coach_email,coach_name,rating,review,call_type,call_status,duration'
        + '&stage=eq.pre&rated_date=gte.' + from + '&rated_date=lte.' + to + '&rating=lte.' + maxR + '&order=rated_at.desc&limit=300'
      if (emails) path += '&coach_email=in.(' + emails.map(e => '"' + String(e).replace(/["\\,()]/g, '') + '"').join(',') + ')'
      const rr = await supabaseAdmin(path, { method: 'GET' })
      if (!rr.ok) return res.status(502).json({ error: 'Ratings read failed (' + rr.status + ')' })
      const rows = await rr.json()
      const team = {}
      for (const x of rows) if (scope.team[x.coach_email]) team[x.coach_email] = scope.team[x.coach_email]
      res.setHeader('Cache-Control', 'private, no-store')
      return res.status(200).json({ ready: true, from, to, ratings: rows, team })
    }
    const rpc = await supabaseAdmin('rpc/coach_nps_summary', {
      method: 'POST',
      body: JSON.stringify({ p_from: from, p_to: to, p_emails: emails }),
    })
    if (!rpc.ok) {
      const detail = (await rpc.text().catch(() => '')).slice(0, 300)
      if (/coach_nps_summary|call_nps_feed|does not exist|PGRST202|42P01/.test(detail)) {
        return res.status(200).json({ ready: false, error: 'Coach NPS tables are not set up yet -- run supabase/sql/call_nps_feed_setup.sql in the Supabase SQL editor, then trigger the call-nps-sync workflow.' })
      }
      return res.status(502).json({ error: 'Coach NPS read failed (' + rpc.status + '): ' + detail })
    }
    const summary = await rpc.json()
    // Only ship Team Mapping rows for coaches that actually appear in the answer
    // (names for rollups). An SSM never learns anyone else's mapping.
    const seen = new Set((summary.by_coach || []).map(x => x.coach_email))
    const team = {}
    for (const e of seen) if (scope.team[e]) team[e] = scope.team[e]
    res.setHeader('Cache-Control', 'private, no-store')
    return res.status(200).json({
      ready: true, from, to,
      scope: { level: scope.level, coachCount: scope.emails ? scope.emails.length : null, email: me.email, coach: coach || null },
      team, ...summary,
    })
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) })
  }
}

// BigQuery lives behind this handler rather than its own file because the
// Vercel Hobby plan is pinned at 12/12 serverless functions. Reached via
// ?source=bigquery&mode=ping|datasets|query|careers_leads|careers_sync|apps_sync|overall_bq_sync.
// ping/datasets/query run arbitrary read-only SQL and stay admin-only
// (configured from the Settings page). careers_leads is a special case -- as of
// 2026-08-24 it runs no SQL at all and reads only the Supabase cache, so it
// stays gated on the leverage_careers page grant rather than on Settings/admin,
// letting an ordinary viewer of that page load its own data at zero BigQuery cost.
// Short-lived, warm-lambda-only cache for the Overall (BigQuery) dashboard's read path
// -- see the long comment inside handleBigQuery for why this exists. Deliberately a
// plain module-level Map (not Supabase/Redis/etc): it only needs to survive across
// requests hitting the SAME warm serverless instance for a few minutes, exactly the
// pattern already used elsewhere in this app (e.g. Ask AI's baseline-context caches).
// A cold start or a different warm instance simply starts empty again -- that's fine,
// the point is cutting REPEATED identical fetches within a short window, not a global
// guarantee.
const OVERALL_BQ_CACHE_TTL_MS = 5 * 60 * 1000
// Rows where all 13 number columns are 0 carry no information (see the filter in the overall_bq_rows
// read). PostgREST `or` syntax; names with spaces must be double-quoted.
const OVERALL_BQ_NONZERO_OR = '(' + ['Total Leads Generated', 'floor_queued', 'Queued on Futwork Human', 'Queued on Futwork AI',
  'Queued on Superbot', 'Futwork Human QL', 'Futwork AI QL', 'Superbot AI QL', 'Total_Spends', 'Total Apps',
  'Total Offers', 'Total Deposits', 'Total RAUs'].map(c => (c.includes(' ') ? '"' + c + '"' : c) + '.gt.0').join(',') + ')'
const OVERALL_BQ_TEXT_COLS = ['lead_date', 'month', 'Source', 'Sub_Source', 'campaign_name']
// Compact answer (fmt=2): every distinct text value is sent ONCE in `dict`, each row is a short array
// (text columns as dictionary positions, -1 = missing, then the numbers). The browser rebuilds the same
// row objects (decodeCompact in src/lib/overallBqCache.js). About 10x smaller than 18 repeated keys.
function overallBqCompact(rows, columns) {
  const textCols = OVERALL_BQ_TEXT_COLS.filter(c => columns.includes(c))
  const numCols = columns.filter(c => !textCols.includes(c))
  const dict = {}, lookup = {}
  textCols.forEach(c => { dict[c] = []; lookup[c] = new Map() })
  const out = []
  for (const r of rows) {
    const line = []
    for (const c of textCols) {
      const v = r[c]
      if (v == null) { line.push(-1); continue }
      let i = lookup[c].get(v)
      if (i === undefined) { i = dict[c].length; dict[c].push(v); lookup[c].set(v, i) }
      line.push(i)
    }
    for (const c of numCols) line.push(r[c])
    out.push(line)
  }
  return { fmt: 2, textCols, numCols, dict, rows: out }
}
const overallBqCache = new Map() // key -> { at, data }
function overallBqCacheGet(key) {
  const hit = overallBqCache.get(key)
  if (hit && Date.now() - hit.at < OVERALL_BQ_CACHE_TTL_MS) return hit.data
  return null
}
function overallBqCacheSet(key, data) {
  overallBqCache.set(key, { at: Date.now(), data })
  if (overallBqCache.size > 200) overallBqCache.delete(overallBqCache.keys().next().value)
}

// Every mode that reads the Overall (BigQuery) page's own cache tables --
// gated on 'overall_bigquery', not 'settings'. Moved to module scope (was a
// local const declared much further down, after the gate check ran) so the
// gate itself can reference the same list its own later dispatch already
// used, rather than the two silently drifting.
//
// FOUND 2026-09-29, same day as the OVERALL_BIGQUERY_EMAILS fix in
// shared/access.mjs: that fix made canAccessDashboard('overall_bigquery',...)
// correctly honor a real Settings grant, and the frontend route guard/nav
// picked it up immediately -- but this endpoint's OWN gate never matched
// that fix. Every mode not explicitly named below fell through to 'settings'
// (admin-only), so a Settings-granted viewer could open the page shell but
// every real data call still 403'd -- the exact "looks granted, silently
// does nothing" failure that fix was supposed to end, just one layer
// deeper. overall_bq_prewarm had the same problem from the opposite
// direction: gated on 'overall' (the SHEET-based Overall page), a
// different dashboardId than the one it actually serves.
const OVERALL_BQ_READ_MODES = ['overall_bq_rows', 'overall_bq_agg_rows', 'overall_bq_bounds', 'overall_bq_synced_at', 'overall_bq_prewarm', 'overall_bq_snapshot']

async function handleBigQuery(req, res, me) {
  const auth = await import('../lib/auth.mjs')
  const mode = (req.query && req.query.mode) || 'ping'
  const gateId = mode === 'careers_leads' ? 'leverage_careers'
    : mode === 'ql_split_totals' ? 'overall'
    : (mode === 'marketing_review_cac' || mode === 'marketing_review_tabs') ? 'marketing_review'
    : mode === 'live_ql_daily_bq' ? 'live_qls'
    : mode === 'cib_vs_portal' ? 'cib_vs_portal'
    : OVERALL_BQ_READ_MODES.includes(mode) ? 'overall_bigquery'
    : 'settings'
  // The Marketing Review deck reads the same Overall BigQuery cache rows, so anyone granted that page can
  // read them too (2026-10-10: viewers granted Marketing Review got "Forbidden" on every slide's figures).
  const mrReadOk = OVERALL_BQ_READ_MODES.includes(mode) && auth.canAccessDashboard(me.role, 'marketing_review')
  if (!mrReadOk && !auth.canAccessDashboard(me.role, gateId)) {
    return res.status(403).json({ error: 'Forbidden' })
  }

  // Leverage Careers is Supabase-only in real time (2026-08-24). This mode used
  // to run the full-table BigQuery scan live -- once on page load, again for
  // Trend, twice more for Compare, ~15.8GB scanned every single time -- which is
  // how one stale browser tab left open on an older bundle quietly burned ~47GB
  // in a single morning. The dashboard itself already reads the Supabase cache
  // directly (src/lib/leverageCareersCache.js), so this endpoint now answers the
  // identical row shape out of that same leverage_careers_daily table and never
  // touches BigQuery at all. It is deliberately answered BEFORE the bigquery.mjs
  // import below: there is no code path left from this mode to a BigQuery job, so
  // nothing here can be billed and nothing here lands in bigquery_jobs. Kept
  // rather than deleted only so any tab still running an older bundle keeps
  // working, at zero cost. careers_sync below is now the ONLY BigQuery reader for
  // this dashboard: 3x/day, on a schedule, never on a user action.
  if (mode === 'careers_leads') {
    const { since, until } = req.query || {}
    if (!isIsoDate(since) || !isIsoDate(until)) {
      return res.status(400).json({ error: 'since and until are required as YYYY-MM-DD' })
    }
    try {
      const { supabaseAdmin } = await import('../lib/auth.mjs')
      // PostgREST caps every response at 1000 rows regardless of limit, and paging
      // without an explicit ORDER BY is a second, independent bug -- so this
      // keyset-pages on row_key, the table's primary key, exactly the way
      // src/lib/leverageCareersCache.js already does on the client.
      const PAGE = 1000
      const cols = 'campaign,lead_date,source,channel,total_leads,total_interested,won'
      const rows = []
      let cursor = null
      for (let guard = 0; guard < 2000; guard++) { // 20,00,000-row safety valve
        let path = 'leverage_careers_daily?select=' + encodeURIComponent(cols + ',row_key')
          + '&lead_date=gte.' + since + '&lead_date=lte.' + until
          + '&order=row_key.asc&limit=' + PAGE
        if (cursor) path += '&row_key=gt.' + encodeURIComponent(cursor)
        const r = await supabaseAdmin(path)
        if (!r.ok) {
          const detail = await r.text().catch(() => '')
          return res.status(502).json({ error: 'Careers cache read failed (' + r.status + '): ' + detail.slice(0, 300) })
        }
        const page = await r.json()
        if (!Array.isArray(page) || page.length === 0) break
        for (const row of page) { const { row_key, ...rest } = row; rows.push(rest) }
        if (page.length < PAGE) break
        cursor = page[page.length - 1].row_key
      }
      // totalBytesProcessed stays in the payload for shape compatibility with the
      // bundles that used to read it. It is genuinely 0 now.
      return res.status(200).json({ configured: true, cached: true, source: 'supabase_cache', rows, totalBytesProcessed: 0 })
    } catch (err) {
      return res.status(500).json({ error: String((err && err.message) || err) })
    }
  }

  // The Overall (BigQuery) dashboard's own read path (src/lib/overallBqCache.js) used to
  // fetch overall_bq_daily / overall_bq_daily_agg directly from the browser with the
  // public Supabase anon key. Investigated live 2026-09-08 (Supabase's own Logs Explorer,
  // grouped by request path over 24h): overall_bq_daily alone was generating ~6,451
  // requests/day -- by far the single biggest table on the project -- which lined up
  // almost exactly with the org's real measured egress (~580MB/day average against a
  // 5GB/month free-tier cap) and is what pushed the account over quota two billing
  // cycles running. Same page, same charts, same numbers either way -- this only changes
  // where the data is fetched FROM.
  //
  // Fix: these four modes mirror overallBqCache.js's four exported functions exactly
  // (same keyset-pagination-on-row_key technique as careers_leads above, for the same
  // reason -- PostgREST caps every response at 1000 rows and an unordered page boundary
  // is not stable), but run server-side and keep a short-lived in-memory copy of
  // whatever was last fetched for a given (mode, since, until, sources) combination.
  // The underlying table only actually changes 2-3x/day (overall-bq-sync.yml), so a
  // 5-minute-old cached answer is never meaningfully stale.
  // MTD Scorecard Slack report only (pmReportV8/V9's "Marketing Efficiency"/
  // "Sales Efficiency" messages) -- the OVERALL row's Total QL/SR/AC now comes
  // from a dedicated "QL Split" Google Sheet (2026-09-18, asked for directly)
  // instead of BigQuery + Monthly QLs' ratio-derived split. Deliberately
  // scoped to ONLY this one report: no other page, KPI card, or dashboard
  // reads this. The sheet is a plain long table -- Day / Provider (Futwork,
  // Futwork AI) / Vertical (SR, AC) / Count -- with NO source/channel
  // dimension and NO Superbot rows, confirmed live via a one-off probe before
  // building this (see git history 2026-09-18). That's exactly why this only
  // covers the "Overall" figures used by both messages: Paid/Organic/Referral
  // (message 1 only) have nothing in this sheet to bucket by, and Superbot is
  // deliberately excluded from Total QL here per direct confirmation, unlike
  // every other "Total QLs" figure elsewhere in this app.
  if (mode === 'marketing_review_tabs') {
    try {
      return res.status(200).json(await fetchMarketingReviewTabs())
    } catch (err) {
      return res.status(502).json({ error: String((err && err.message) || err) })
    }
  }
  if (mode === 'marketing_review_cac') {
    try {
      return res.status(200).json(await fetchH1CacSheet())
    } catch (err) {
      return res.status(502).json({ error: String((err && err.message) || err) })
    }
  }
  if (mode === 'ql_split_totals') {
    const { since, until } = req.query || {}
    if (!isIsoDate(since) || !isIsoDate(until)) {
      return res.status(400).json({ error: 'since and until are required as YYYY-MM-DD' })
    }
    try {
      return res.status(200).json(await fetchQlSplitSheetTotals(since, until))
    } catch (err) {
      return res.status(502).json({ error: String((err && err.message) || err) })
    }
  }
  // Overall (BigQuery) page's own DEFAULT-view prewarm (2026-09-19, direct ask:
  // "on first click or refresh ... it should open up instantly"). Written by
  // .github/workflows/overall-bq-sync.yml's own last step -- see that file's
  // comment for the full story of why this exists (no amount of making the LIVE
  // fetch faster removes the fact that someone has to wait for it; this removes
  // the wait entirely for the one view -- current month + prior month,
  // unfiltered -- that a plain page load always needs). Deliberately a single
  // unconditional read, no since/until params: the CLIENT decides whether the
  // stored [since,until] actually covers what it currently needs
  // (OverallDashboard.jsx checks this before using it), this endpoint just
  // hands back whatever the last sync computed.
  //
  // Stored under app_preferences (key 'overall_bq_prewarm_default'), not a
  // dedicated table -- a new table needs a one-time manual SQL-editor step,
  // which was explicitly declined for this feature; app_preferences already
  // exists with RLS already disabled, so this needs no setup at all.
  if (mode === 'overall_bq_prewarm') {
    try {
      const { supabaseAdmin } = await import('../lib/auth.mjs')
      const r = await supabaseAdmin("app_preferences?select=value&key=eq.overall_bq_prewarm_default")
      if (!r.ok) throw new Error('overall_bq_prewarm_default read failed (' + r.status + ')')
      const rows = await r.json()
      const v = rows[0] && rows[0].value
      return res.status(200).json(v && Array.isArray(v.rows) ? {
        since: v.since, until: v.until, rowCount: v.row_count,
        rows: v.rows, syncedAt: v.synced_at,
      } : { rows: null })
    } catch (err) {
      // Best-effort -- a missing/failed prewarm just means the caller falls
      // through to the existing live-fetch path, exactly as it always has.
      return res.status(200).json({ rows: null, error: String((err && err.message) || err) })
    }
  }
  // OVERALL_BQ_READ_MODES is module-scope now (see its declaration above
  // handleBigQuery, next to the gate) -- includes 'overall_bq_prewarm' too,
  // which is harmless here since that mode already returned earlier above.
  // 2026-12-12: signed links to the per-month snapshot files that overall-bq-sync.yml
  // writes to Supabase Storage (quantum-cache/overall/<YYYY-MM>.json.gz). Links are given
  // only when overall/manifest.json was built from the table as it stands right now (its
  // synced_at equals the table's newest synced_at, read uncached) and lists every month
  // asked for; otherwise { fresh: false } and the page reads the table live as before.
  if (mode === 'overall_bq_snapshot') {
    res.setHeader('Cache-Control', 'private, no-store')
    const months = String((req.query || {}).months || '').split(',').filter(m => /^\d{4}-\d{2}$/.test(m))
    if (!months.length || months.length > 24) return res.status(400).json({ error: 'months must be 1-24 YYYY-MM values' })
    const base = process.env.SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    const H = { apikey: key, Authorization: 'Bearer ' + key }
    try {
      const { supabaseAdmin } = await import('../lib/auth.mjs')
      const [tr, mr] = await Promise.all([
        supabaseAdmin('overall_bq_daily?select=synced_at&order=synced_at.desc&limit=1', { signal: AbortSignal.timeout(10000) }),
        fetch(base + '/storage/v1/object/quantum-cache/overall/manifest.json', { headers: H, signal: AbortSignal.timeout(10000) }),
      ])
      if (!tr.ok || !mr.ok) return res.status(200).json({ fresh: false, reason: 'read ' + tr.status + '/' + mr.status })
      const t = await tr.json()
      const manifest = await mr.json()
      const tableSynced = t[0] && t[0].synced_at ? Date.parse(t[0].synced_at) : NaN
      const fileSynced = manifest && manifest.synced_at ? Date.parse(manifest.synced_at) : NaN
      if (!(tableSynced === fileSynced)) return res.status(200).json({ fresh: false, reason: 'stale' })
      const have = (manifest && manifest.months) || {}
      if (months.some(m => !have[m])) return res.status(200).json({ fresh: false, reason: 'missing month' })
      const sr = await fetch(base + '/storage/v1/object/sign/quantum-cache', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, H),
        body: JSON.stringify({ expiresIn: 300, paths: months.map(m => 'overall/' + m + '.json.gz') }),
        signal: AbortSignal.timeout(10000),
      })
      if (!sr.ok) return res.status(200).json({ fresh: false, reason: 'sign ' + sr.status })
      const signed = await sr.json()
      const urls = {}
      for (const x of (Array.isArray(signed) ? signed : [])) {
        const m = /overall\/(\d{4}-\d{2})\.json\.gz/.exec(x.path || '')
        const u = x.signedURL || x.signedUrl
        if (m && u && !x.error) urls[m[1]] = base + '/storage/v1' + u
      }
      if (months.some(m => !urls[m])) return res.status(200).json({ fresh: false, reason: 'sign incomplete' })
      return res.status(200).json({ fresh: true, syncedAt: manifest.synced_at, urls })
    } catch (e) {
      return res.status(200).json({ fresh: false, reason: 'error' })
    }
  }
  if (OVERALL_BQ_READ_MODES.includes(mode)) {
    const { supabaseAdmin } = await import('../lib/auth.mjs')
    const { since, until, sources } = req.query || {}
    const sourceList = String(sources || '').split(',').map(s => s.trim()).filter(s => s && s !== 'All')
    const wantCompact = String((req.query || {}).fmt || '') === '2'
    const cacheKey = JSON.stringify([mode, since || '', until || '', sourceList, wantCompact ? 2 : 1])
    const cached = overallBqCacheGet(cacheKey)
    if (cached) return res.status(200).json(Object.assign({}, cached, { fromCache: true }))

    try {
      let payload
      if (mode === 'overall_bq_bounds') {
        const one = async dir => {
          const p = 'overall_bq_daily?select=lead_date_iso&lead_date_iso=not.is.null&order=lead_date_iso.' + dir + '&limit=1'
          const r = await supabaseAdmin(p)
          if (!r.ok) throw new Error('overall_bq_daily bounds read failed (' + r.status + ')')
          const j = await r.json()
          return j[0] ? j[0].lead_date_iso : null
        }
        const [min, max] = await Promise.all([one('asc'), one('desc')])
        payload = { min, max }
      } else if (mode === 'overall_bq_synced_at') {
        const r = await supabaseAdmin('overall_bq_daily?select=synced_at&order=synced_at.desc&limit=1')
        if (!r.ok) throw new Error('overall_bq_daily synced_at read failed (' + r.status + ')')
        const j = await r.json()
        payload = { synced_at: j[0] && j[0].synced_at ? j[0].synced_at : null }
      } else {
        if (!isIsoDate(since) || !isIsoDate(until)) {
          return res.status(400).json({ error: 'since and until are required as YYYY-MM-DD' })
        }
        // Column lists and quoting rule copied verbatim from overallBqCache.js's
        // BQ_COLUMNS / AGG_COLUMNS, named EXACTLY as BigQuery/the sync return them --
        // that byte-identical naming is what lets a row drop straight into
        // OverallDashboard's existing mapRow() with no translation layer.
        const table = mode === 'overall_bq_agg_rows' ? 'overall_bq_daily_agg' : 'overall_bq_daily'
        const columns = mode === 'overall_bq_agg_rows' ? [
          'lead_date', 'month', 'Source',
          'Total Leads Generated', 'floor_queued', 'Queued on Futwork Human', 'Queued on Futwork AI', 'Queued on Superbot',
          'Futwork Human QL', 'Futwork AI QL', 'Superbot AI QL',
          'Total_Spends', 'Total Apps', 'Total Offers', 'Total Deposits', 'Total RAUs',
        ] : [
          'lead_date', 'month', 'Source', 'Sub_Source', 'campaign_name',
          'Total Leads Generated', 'floor_queued', 'Queued on Futwork Human', 'Queued on Futwork AI', 'Queued on Superbot',
          'Futwork Human QL', 'Futwork AI QL', 'Superbot AI QL',
          'Total_Spends', 'Total Apps', 'Total Offers', 'Total Deposits', 'Total RAUs',
        ]
        const select = columns.map(c => (/^[a-z_]+$/.test(c) ? c : '"' + c + '"')).join(',')
        // Was 1000 -- PostgREST's own hard per-request cap, previously fixed at 1000
        // regardless of what a caller asked for. The Supabase project's Data API "Max
        // rows" setting was raised to 10,000 (2026-09-19, directly to cut this page's
        // real round-trip count -- a normal MTD view's ~50,000 rows needed ~50 pages at
        // 1,000/page), so this can now actually ask for more per request and get it.
        // First tried 5,000 -- live-tested against 4 real month-wide ranges and 2 of
        // the 4 came back with a genuine `57014 canceling statement due to statement
        // timeout`, not just slow -- a real regression, the exact failure class this
        // file's own history already hit once before (2026-09-13, from an expensive
        // COUNT query; this time from the page size itself, on a table where the date
        // filter can't be satisfied by the row_key index alone, forcing a wider scan
        // that scales with how many matching rows a single page has to collect).
        // Backed off to 2,000, which is still a real 2x cut in round trips over the
        // 1,000 baseline, without reproducing the timeout in the same live retest.
        const PAGE = 2000
        // A wide range against overall_bq_daily (raw, one row per campaign -- unlike
        // the small agg table) can need far more pages than this function's own 60s
        // ceiling (export const maxDuration below) allows -- confirmed live 2026-09-08:
        // a 2-month range against the raw table genuinely timed out here, where the OLD
        // client-side version had no such ceiling and would just take longer. Rather
        // than let Vercel kill the function outright, bail out cleanly at a safe budget
        // and say so -- overallBqCache.js falls back to fetching the rest directly from
        // Supabase for exactly this case, so a wide query still succeeds, just without
        // the caching benefit for its own tail end.
        const startedAt = Date.now()
        const TIME_BUDGET_MS = 40000
        // Split [since,until] into calendar-month chunks and fetch them CONCURRENTLY
        // (2026-09-19, asked for directly -- the page was taking 20-30s to load).
        // Was a single sequential keyset-pagination loop across the whole range --
        // a normal MTD view alone spans the current month PLUS the prior month (for
        // the delta %s), often 50,000+ rows at 1,000/page = ~50 round trips paid one
        // at a time. A parallel-fetch attempt on 2026-09-13 tried to speed this up by
        // asking Postgres for an exact COUNT(*) first (to know how many offset/limit
        // batches to fire) -- that COUNT itself started timing out (57014) under real
        // load and had to be reverted. This avoids that failure mode entirely: no
        // COUNT query anywhere. Splitting by calendar month is a boundary the caller
        // already controls, so each chunk just runs the SAME proven keyset-pagination
        // loop as before, independently -- N of them at once instead of one long queue.
        // Concurrency capped at 3, matching the limit that already fixed this exact
        // class of Postgres contention on this same table's WRITE side (2026-09-06,
        // overall-bq-sync.yml: 16-way concurrent upserts caused 57014s, 3-way didn't).
        function splitIntoMonthChunks(sinceStr, untilStr) {
          const [, um0, ] = untilStr.split('-')
          let [cy, cm] = sinceStr.split('-').map(Number)
          const uy = Number(untilStr.split('-')[0]), um = Number(um0)
          const chunks = []
          let curStart = sinceStr
          while (cy < uy || (cy === uy && cm <= um)) {
            const isLast = cy === uy && cm === um
            const lastDay = new Date(cy, cm, 0).getDate() // cm is 1-indexed, so day 0 of it = last day of that month
            const curEnd = isLast ? untilStr : cy + '-' + String(cm).padStart(2, '0') + '-' + String(lastDay).padStart(2, '0')
            chunks.push({ since: curStart, until: curEnd })
            cm++
            if (cm > 12) { cm = 1; cy++ }
            curStart = cy + '-' + String(cm).padStart(2, '0') + '-01'
          }
          return chunks
        }
        async function fetchOneChunk(chunkSince, chunkUntil, cursorIn) {
          const rows = []
          let cursor = cursorIn || null
          let truncated = false
          for (let guard = 0; guard < 2000; guard++) { // 20,00,000-row safety valve
            if (Date.now() - startedAt > TIME_BUDGET_MS) { truncated = true; break }
            // 2026-10-27: the raw table is read in (lead_date_iso, row_key) order, not row_key alone.
            // Ordered by row_key (an md5, so random) Postgres walked the primary key and threw away
            // 25,000 rows to find 1,000 (8,500 disk reads, 15 to 18 s, then statement timeouts); ordered
            // by date it uses the date index and the same page takes about 7 ms (measured with EXPLAIN
            // ANALYZE). The cursor is 'YYYY-MM-DD|row_key'. The small agg table keeps row_key order.
            const byDate = table === 'overall_bq_daily'
            let path = table + '?select=' + encodeURIComponent(select + ',row_key' + (byDate ? ',lead_date_iso' : ''))
              + '&lead_date_iso=gte.' + chunkSince + '&lead_date_iso=lte.' + chunkUntil
              + '&order=' + (byDate ? 'lead_date_iso.asc,row_key.asc' : 'row_key.asc') + '&limit=' + PAGE
            if (sourceList.length) {
              const list = '(' + sourceList.map(v => '"' + String(v).replace(/"/g, '') + '"').join(',') + ')'
              path += '&Source=in.' + encodeURIComponent(list)
            }
            // Raw table only: leave out rows where EVERY number is 0 -- they add nothing to any sum
            // (checked 2026-10-26: totals for 1-7 Oct identical with and without them) but were
            // about half of the rows read for that week (6,777 vs 3,488), and the unfiltered read
            // also hit real 500s the filtered one did not. overallBqCache.js's direct-read fallback
            // uses the exact same filter so a truncated chunk finishes on the same basis.
            if (byDate) {
              const ci = cursor ? String(cursor).indexOf('|') : -1
              if (ci > 0) {
                const cd = String(cursor).slice(0, ci), ck = String(cursor).slice(ci + 1)
                path += '&and=' + encodeURIComponent('(or' + OVERALL_BQ_NONZERO_OR + ',or(lead_date_iso.gt.' + cd + ',and(lead_date_iso.eq.' + cd + ',row_key.gt.' + ck + ')))')
              } else {
                path += '&or=' + encodeURIComponent(OVERALL_BQ_NONZERO_OR)
              }
            } else if (cursor) path += '&row_key=gt.' + encodeURIComponent(cursor)
            const r = await supabaseAdmin(path)
            if (!r.ok) {
              const detail = await r.text().catch(() => '')
              throw new Error(table + ' read failed (' + r.status + '): ' + detail.slice(0, 300))
            }
            const page = await r.json()
            if (!Array.isArray(page) || page.length === 0) break
            for (const row of page) { const { row_key, lead_date_iso, ...rest } = row; rows.push(rest) }
            if (page.length < PAGE) break
            const lastRow = page[page.length - 1]
            cursor = byDate ? (lastRow.lead_date_iso + '|' + lastRow.row_key) : lastRow.row_key
          }
          return { since: chunkSince, until: chunkUntil, rows, truncated, cursor: truncated ? cursor : null }
        }
        const chunks = splitIntoMonthChunks(since, until)
        const CONCURRENCY = 3
        const chunkResults = []
        let nextChunkIdx = 0
        async function worker() {
          while (nextChunkIdx < chunks.length) {
            const my = chunks[nextChunkIdx++]
            chunkResults.push(await fetchOneChunk(my.since, my.until))
          }
        }
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker))
        const rows = chunkResults.flatMap(c => c.rows)
        const remainingRanges = chunkResults.filter(c => c.truncated).map(c => ({ since: c.since, until: c.until, cursor: c.cursor }))
        // A truncated result is never cached and never labeled fromCache -- it is
        // incomplete by construction, so it must never be handed to a later caller as
        // if it were the whole answer. remainingRanges names exactly which chunk(s)
        // didn't finish and where each left off, so the client's fallback can resume
        // precisely there instead of re-fetching (and re-billing egress for) rows this
        // call already retrieved.
        if (remainingRanges.length) return res.status(200).json(Object.assign(wantCompact ? overallBqCompact(rows, columns) : { rows }, { truncated: true, remainingRanges, fromCache: false }))
        payload = wantCompact ? overallBqCompact(rows, columns) : { rows }
      }
      overallBqCacheSet(cacheKey, payload)
      return res.status(200).json(Object.assign({}, payload, { fromCache: false }))
    } catch (err) {
      return res.status(500).json({ error: String((err && err.message) || err) })
    }
  }

  const bq = await import('../lib/bigquery.mjs')
  const creds = bq.bigQueryCreds()
  if (!bq.bigQueryConfigured(creds)) {
    return res.status(500).json({
      error: 'BigQuery is not configured -- set BIGQUERY_CLIENT_ID, BIGQUERY_CLIENT_SECRET and BIGQUERY_REFRESH_TOKEN in Vercel env.',
      configured: false,
    })
  }
  try {
    if (mode === 'careers_sync') {
      // Mirrors the careers_leads query above but with NO since/until -- the
      // WHERE clause can't prune this table anyway (see the comment on
      // careers_leads), so a full-history pull costs the exact same scan as any
      // narrower one and captures everything the page/Trend/Compare could ever
      // ask for in one shot. Runs 3x/day (see .github/workflows/
      // leverage-careers-sync.yml) rather than hourly, matching how often the
      // underlying LeadSquared export into BigQuery actually refreshes
      // (~9:30am/2pm/9pm IST) -- syncing more often than the source data
      // changes would just re-scan the same ~11.5GB for nothing new.
      const { supabaseAdmin } = await import('../lib/auth.mjs')
      const crypto = await import('crypto')
      // bigQuerySelect caps at 20,000 rows in ONE call with no error on a
      // short read -- the real result here is already 19,677 rows (measured
      // 2026-08-23) and only grows, so bigQuerySelectAll (follows BigQuery's
      // pageToken, refuses a truncated read) is required here, not optional.
      // mis_marketing_career scans ~26.6GB per run (measured 2026-10-05), unlike
      // the old ~11.5GB careers table -- cap raised from 20GB to 35GB. At list
      // price that is roughly Rs14/run, so 3 runs/day is ~Rs1,300/month.
      const out = await bq.bigQuerySelectAll(CAREERS_V2_SQL, {
        maxBytes: 35_000_000_000, mode: 'careers_sync', dashboardId: 'leverage_careers', userEmail: me.email,
      })
      const rows = out.rows || []
      const syncId = crypto.randomUUID()
      const syncedAt = new Date().toISOString()
      const payload = rows.map(r => {
        const key = [r.lead_date || '', r.source || '', r.sub_source || '', r.campaign || ''].join('|')
        return {
          row_key: crypto.createHash('md5').update(key).digest('hex'),
          lead_date: r.lead_date || null,
          source: r.source || null,
          sub_source: r.sub_source || null,
          campaign: r.campaign || null,
          total_leads: Number(r.total_leads) || 0,
          total_interested: Number(r.total_interested) || 0,
          won: Number(r.won) || 0,
          won_snapshot: Number(r.won_snapshot) || 0,
          spend: Number(r.spend) || 0,
          sync_id: syncId,
          synced_at: syncedAt,
        }
      })
      // upsertBatchesConcurrent (defined above, already proven live for
      // overall_bq_daily_agg) retries each batch with backoff before giving
      // up -- the plain single-attempt loop this replaced aborted the WHOLE
      // sync on the first transient hiccup, which is exactly what happened
      // live 3x in one week (2026-09-12/13/14, all "Supabase upsert failed:
      // Gateway Timeout" on one random batch out of ~41, zero retry). Only
      // throws once a batch has failed 3 real attempts, so a genuine,
      // persistent outage still surfaces as a real 502 below rather than
      // being silently swallowed.
      try {
        await upsertBatchesConcurrent(supabaseAdmin, 'leverage_careers_v2_daily', payload, 500, 8)
      } catch (e) {
        return res.status(502).json({ configured: true, ok: false, error: 'Supabase upsert failed: ' + (e?.message || String(e)), rowCount: rows.length })
      }
      // Prune rows this run didn't touch (e.g. a campaign/day/source/channel
      // combination that no longer appears in BigQuery at all). Only reached
      // once every batch above has actually landed -- pruning after a
      // genuinely failed upsert would delete still-good rows for exactly the
      // ones this run couldn't refresh.
      // A 0-row BigQuery read (transient upstream blip) must not wipe the table.
      if (rows.length > 0) await supabaseAdmin(`leverage_careers_v2_daily?sync_id=neq.${syncId}`, { method: 'DELETE' })
      return res.status(200).json({ configured: true, ok: true, rowCount: rows.length, syncId, syncedAt, totalBytesProcessed: out.totalBytesProcessed })
    }
    // Once/day (see .github/workflows/apps-sync.yml, 9am IST) -- the user's
    // own explicit ask was "no real time refresh". APPS_SQL has no
    // since/until to narrow with, so every run pulls the current full table
    // and this wholesale-replaces apps_feed (delete-anything-not-touched,
    // same pattern as careers_sync above), rather than only ever appending.
    if (mode === 'apps_sync') {
      const { supabaseAdmin } = await import('../lib/auth.mjs')
      const crypto = await import('crypto')
      // Real cost: a dry run of this exact query (2026-09-07, after dropping
      // the unused coach_referral_intake_funnel join) came back at 33.9GB --
      // still comfortably under careers_sync's 20GB floor's sibling ceiling
      // here, kept with headroom, far under the server-side BQ_BYTES_CEILING
      // safety valve in lib/bigquery.mjs.
      const out = await bq.bigQuerySelectAll(APPS_SQL, {
        maxBytes: 60_000_000_000, mode: 'apps_sync', dashboardId: 'apps', userEmail: me.email,
      })
      const rows = out.rows || []
      const syncId = crypto.randomUUID()
      const syncedAt = new Date().toISOString()
      const payload = rows.map((r, i) => {
        const key = [r.user_id_uuid || '', r.opportunity_id || '', r.prospect_id || '', i].join('|')
        return {
          row_key: crypto.createHash('md5').update(key).digest('hex'),
          user_id_uuid: r.user_id_uuid || null,
          destination_country: r.destination_country || null,
          destination_country_group: r.destination_country_group || null,
          destination_country_original: r.destination_country_original || null,
          intake_category: r.intake_category || null,
          intake_date: r.intake_date || null,
          school_name: r.school_name || null,
          course_name: r.course_name || null,
          first_app_submitted_at: r.First_App_Submitted_At || null,
          first_app_month: r.First_App_Month || null,
          first_app_date: r.First_App_Date || null,
          prospect_id: r.prospect_id || null,
          opportunity_id: r.opportunity_id || null,
          source: r.source || null,
          vertical: r.Vertical || null,
          country2: r.country2 || null,
          futwork_human: r.Futwork_Human || null,
          futwork_ai: r.Futwork_AI || null,
          sub_source: r.sub_source || null,
          opp_first_campaign_name: r.opp_first_campaign_name || null,
          sync_id: syncId,
          synced_at: syncedAt,
        }
      })
      // ~60k rows since the 2023 backfill (2026-10-10): 120+ sequential batches
      // plus the BigQuery read ran past this function's 60s limit, so a run could
      // die before pruning and a second run then left both runs' rows in the
      // table (row_key includes the row index, so two runs never share keys).
      // Same bounded-concurrency, retry-with-backoff upsert careers_sync uses.
      try {
        await upsertBatchesConcurrent(supabaseAdmin, 'apps_feed', payload, 500, 6)
      } catch (e) {
        return res.status(502).json({ configured: true, ok: false, error: String((e && e.message) || e), rowCount: rows.length })
      }
      // A 0-row BigQuery result is almost always a transient upstream hiccup
      // (confirmed 2026-09-23: the source tables were briefly empty for one
      // scheduled run, recovered on a manual retry 90 minutes later), not a
      // real "the table is now empty" signal -- pruning unconditionally here
      // would wipe every pre-existing row, since none of them carry the fresh
      // syncId. Same guard pattern as the 2026-09-17 Overall BQ sync agg-table
      // fix: skip the prune entirely when there's nothing new to justify it,
      // leaving yesterday's good data in place instead of destroying it.
      if (rows.length > 0) {
        await supabaseAdmin(`apps_feed?sync_id=neq.${syncId}`, { method: 'DELETE' })
      }
      return res.status(200).json({ configured: true, ok: true, rowCount: rows.length, syncId, syncedAt, totalBytesProcessed: out.totalBytesProcessed, pruned: rows.length > 0 })
    }
    // Coach NPS (pre-sales) mirror -- see callNpsSql above. Daily, cheap trailing
    // window by default; pass since/until (YYYY-MM-DD, IST) to backfill, one week
    // per call keeps each run well inside Vercel's 60s limit.
    if (mode === 'cib_vs_portal') {
      // Sales data check (2026-11-21): the Source wise CIB sheet (typed by the sales team via B2C-OND) against the
      // Student Portal's own order tables in BigQuery (leverage_direct.pp_orders + pp_order_payments, views on
      // sp_latest). Admin only. Returns raw rows; the page does the matching so it can filter and drill down.
      // Sheet: "FY 2027" tab for Apr to Sep 2026 (rows "Added by Quantum" skipped, those are the Oct/Nov copies),
      // "Oct Live 2026" and later Live tabs for Oct onward. Portal: payments dated from 1 Apr 2026, rejected and
      // failed left out on the page (they are returned so the page can show them). Each sheet email / prospect id
      // is resolved to a portal user (users_meta) so matching is by student, not by spelling of an email.
      if (me.role !== 'admin') return res.status(403).json({ ok: false, error: 'Admin only' })
      const force = req.query && req.query.refresh === '1'
      if (!force && _cibVsPortalCache && Date.now() - _cibVsPortalCache.at < 30 * 60 * 1000) {
        return res.status(200).json(Object.assign({}, _cibVsPortalCache.body, { fromCache: true }))
      }
      const SINCE = '2026-04-01'
      const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
      const token = await sheetsWriteToken()
      const now = new Date(Date.now() + 5.5 * 3600 * 1000)
      const liveTabs = []
      for (let d = new Date(Date.UTC(2026, 9, 1)); d <= now; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
        liveTabs.push({ name: MON_ABBR[d.getUTCMonth()] + ' Live ' + d.getUTCFullYear(), mk: d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') })
      }
      const readTab = async name => {
        const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${CIB_SHEET_ID}/values/${encodeURIComponent("'" + name + "'")}!A1:AH8000?valueRenderOption=UNFORMATTED_VALUE`, { headers: { Authorization: `Bearer ${token}` } })
        const d = await r.json().catch(() => ({}))
        if (!r.ok || !Array.isArray(d.values)) return { error: (d.error && d.error.message) || ('HTTP ' + r.status) }
        return { values: d.values }
      }
      const cleanEmail = v => String(v == null ? '' : v).trim().toLowerCase().replace(/[^a-z0-9._%+@-]/g, '')
      const cleanPid = v => { const x = String(v == null ? '' : v).trim().toLowerCase(); return /^[0-9a-f-]{36}$/.test(x) ? x : '' }
      const money = v => { const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : 0 }
      const tabs = {}
      const sheetRows = []
      const tabReads = await Promise.all([readTab('FY 2027'), ...liveTabs.map(t => readTab(t.name))])
      // FY 2027 tab: one row per sale, Month like "Apr-26", amount "Net CIB - As per Fin sheet".
      {
        const t = tabReads[0]
        if (t.error) tabs['FY 2027'] = { error: t.error }
        else {
          const head = t.values[0].map(h => String(h || '').trim().toLowerCase().replace(/\s+/g, ' '))
          const f = (...n) => { for (const x of n) { const i = head.indexOf(x); if (i >= 0) return i } return -1 }
          const iMail = f('student leverage email id', 'student leverage mail'), iPid = f('prospect id'), iStp = f('stp'), iMonth = f('month'), iYear = f('year')
          const iType = f('ac/ vas', 'ac/vas'), iAmt = f('net cib - as per fin sheet', 'net cib', 'cib amount'), iPkg = f('correct package'), iAdded = f('added by quantum')
          let n = 0, skipped = 0
          t.values.slice(1).forEach((row, i) => {
            const amt = money(row[iAmt]); const email = cleanEmail(row[iMail]); const type = String(row[iType] || '').trim().toUpperCase()
            if (!amt && !email) return
            if (iAdded >= 0 && String(row[iAdded] || '').trim()) { skipped++; return }
            // Month is text ("Aug-26") on some rows and a real date cell (a Sheets serial number) on others (Apr to Jul).
            let mk = ''
            const mv = row[iMonth]
            if (typeof mv === 'number' && mv > 30000) mk = new Date(Date.UTC(1899, 11, 30) + mv * 86400000).toISOString().slice(0, 7)
            else {
              const m = String(mv || '').trim().toLowerCase().match(/^([a-z]{3})/)
              if (!m || !MONTHS[m[1]]) return
              const yRaw = String(mv || '').match(/(\d{2,4})\s*$/)
              const yy = yRaw ? (yRaw[1].length === 2 ? '20' + yRaw[1] : yRaw[1]) : String(row[iYear] || '2026')
              mk = yy + '-' + String(MONTHS[m[1]]).padStart(2, '0')
            }
            if (mk < SINCE.slice(0, 7) || mk > '2026-09') return
            sheetRows.push({ tab: 'FY 2027', row: i + 2, mk, date: null, name: '', email, pid: cleanPid(row[iPid]), stp: String(row[iStp] || '').trim(), type: type === 'VAS' ? 'VAS' : type === 'AC' ? 'AC' : type || '?', pkg: String(row[iPkg] || '').trim(), amt })
            n++
          })
          tabs['FY 2027'] = { rows: n, skippedAddedByQuantum: skipped }
        }
      }
      // Live tabs: one row per payment, Date "03/11/26" (DD/MM/YY, sometimes a Sheets serial), amount "CIB Amount".
      liveTabs.forEach((lt, k) => {
        const t = tabReads[k + 1]
        if (t.error) { tabs[lt.name] = { error: t.error }; return }
        const head = t.values[0].map(h => String(h || '').trim().toLowerCase().replace(/\s+/g, ' '))
        const f = (...n) => { for (const x of n) { const i = head.indexOf(x); if (i >= 0) return i } return -1 }
        const iMail = f('student leverage mail', 'student leverage email id'), iPid = f('prospect id'), iStp = f('stp'), iDate = f('date'), iName = f('student name')
        const iType = f('ac/vas', 'ac/ vas'), iAmt = f('cib amount'), iPkg = f('country'), iMode = f('mode'), iPay = f('payment status'), iTeam = f('team')
        let n = 0
        t.values.slice(1).forEach((row, i) => {
          const amt = money(row[iAmt]); const email = cleanEmail(row[iMail])
          if (!amt) return
          let date = null
          const dv = row[iDate]
          if (typeof dv === 'number' && dv > 30000) date = new Date(Date.UTC(1899, 11, 30) + dv * 86400000).toISOString().slice(0, 10)
          else { const mm = String(dv || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/); if (mm) date = (mm[3].length === 2 ? '20' + mm[3] : mm[3]) + '-' + mm[2].padStart(2, '0') + '-' + mm[1].padStart(2, '0') }
          const type = String(row[iType] || '').trim().toUpperCase()
          sheetRows.push({ tab: lt.name, row: i + 2, mk: lt.mk, date, name: String(row[iName] || '').trim(), email, pid: cleanPid(row[iPid]), stp: String(row[iStp] || '').trim(), type: type === 'VAS' ? 'VAS' : type === 'AC' ? 'AC' : type || '?', pkg: String(row[iPkg] || '').trim(), mode: String(row[iMode] || '').trim(), payStatus: String(row[iPay] || '').trim(), team: String(row[iTeam] || '').trim(), amt })
          n++
        })
        tabs[lt.name] = { rows: n }
      })
      const emails = [...new Set(sheetRows.map(r => r.email).filter(e => /@/.test(e)))]
      const pids = [...new Set(sheetRows.map(r => r.pid).filter(Boolean))]
      const opts = { maxBytes: 8_000_000_000, mode: 'cib_vs_portal', dashboardId: 'settings', userEmail: me.email, timeoutMs: 50000 }
      const umCte = `um AS (SELECT user_id_uuid, LOWER(TRIM(leverage_email)) e1, LOWER(TRIM(leverage_email2)) e2, LOWER(CAST(prospect_id AS STRING)) pid FROM \`leverage_direct.users_meta\` WHERE user_id_uuid IS NOT NULL)`
      const portalSql = `WITH o AS (SELECT order_id, user_id_uuid, product_name, package_name, created_at, amount_after_discount, payment_plan FROM \`leverage_direct.pp_orders\` WHERE IFNULL(is_deleted, 0) = 0),
        ${umCte},
        u AS (SELECT user_id_uuid, ANY_VALUE(e1) e1, ANY_VALUE(e2) e2, ANY_VALUE(pid) pid FROM um WHERE user_id_uuid IN (SELECT user_id_uuid FROM o) GROUP BY 1)
        SELECT 'pay' AS kind, p.order_payment_id AS id, p.order_id, FORMAT_TIMESTAMP('%Y-%m-%d', COALESCE(p.date_of_payment, p.created_at), 'Asia/Kolkata') AS d,
          p.date_of_payment IS NOT NULL AS dated, p.payment_amount AS amt, p.payment_status AS status, p.payment_type AS ptype, p.payment_via AS via,
          o.product_name AS product, o.package_name AS package, o.amount_after_discount AS order_amt, o.payment_plan AS plan, o.user_id_uuid AS uid, u.e1, u.e2, u.pid
        FROM \`leverage_direct.pp_order_payments\` p JOIN o USING (order_id) LEFT JOIN u ON u.user_id_uuid = o.user_id_uuid
        WHERE IFNULL(p.is_deleted, 0) = 0 AND DATE(COALESCE(p.date_of_payment, p.created_at), 'Asia/Kolkata') >= DATE '${SINCE}'
        UNION ALL
        SELECT 'order', o.order_id, o.order_id, FORMAT_TIMESTAMP('%Y-%m-%d', o.created_at, 'Asia/Kolkata'), TRUE, o.amount_after_discount, NULL, NULL, NULL,
          o.product_name, o.package_name, o.amount_after_discount, o.payment_plan, o.user_id_uuid, u.e1, u.e2, u.pid
        FROM o LEFT JOIN u ON u.user_id_uuid = o.user_id_uuid`
      // Sheet emails / prospect ids -> portal users. Two plain joins (an OR join on two email columns timed out before).
      // Keys go in as one '|'-joined string per query and in batches, because BigQuery caps a query at 100,000 characters.
      const keyBatches = []
      for (let i = 0; i < emails.length; i += 1800) keyBatches.push({ kt: 'e', list: emails.slice(i, i + 1800) })
      for (let i = 0; i < pids.length; i += 1800) keyBatches.push({ kt: 'p', list: pids.slice(i, i + 1800) })
      const keysSqlFor = b => `WITH ${umCte}, s AS (SELECT k FROM UNNEST(SPLIT('${b.list.join('|')}', '|')) AS k)
        ` + (b.kt === 'e'
          ? `SELECT 'e' AS kt, s.k, ANY_VALUE(um.user_id_uuid) AS uid FROM s JOIN um ON um.e1 = s.k GROUP BY 2
        UNION ALL SELECT 'e', s.k, ANY_VALUE(um.user_id_uuid) FROM s JOIN um ON um.e2 = s.k GROUP BY 2`
          : `SELECT 'p' AS kt, s.k, ANY_VALUE(um.user_id_uuid) AS uid FROM s JOIN um ON um.pid = s.k GROUP BY 2`)
      const [portal, ...keyRuns] = await Promise.all([bq.bigQuerySelectAll(portalSql, opts), ...keyBatches.map(b => bq.bigQuerySelectAll(keysSqlFor(b), opts))])
      const keys = { rows: keyRuns.flatMap(k => k.rows || []), totalBytesProcessed: keyRuns.reduce((t, k) => t + (Number(k.totalBytesProcessed) || 0), 0) }
      const keyMap = {}
      for (const r of keys.rows || []) if (r.k && r.uid) keyMap[(r.kt === 'p' ? 'p:' : 'e:') + r.k] = r.uid
      const body = {
        ok: true, since: SINCE, builtAt: new Date().toISOString(), tabs, sheetRows,
        portalRows: (portal.rows || []).map(r => ({ kind: r.kind, id: r.id, order_id: r.order_id, d: r.d, dated: r.dated, amt: Number(r.amt) || 0, status: r.status, product: r.product, package: r.package, order_amt: Number(r.order_amt) || 0, plan: r.plan, uid: r.uid, e1: r.e1, e2: r.e2, pid: r.pid })),
        keyMap, bytes: (Number(portal.totalBytesProcessed) || 0) + (Number(keys.totalBytesProcessed) || 0),
      }
      _cibVsPortalCache = { at: Date.now(), body }
      return res.status(200).json(body)
    }
    if (mode === 'route_funnel') {
      // Lead-route funnel analysis (2026-10-17): offline / online x Futwork-queued or not, with SR deposits and AC sales.
      // Admin only. Reads the CIB workbook (AC sales, with Prospect ID) via the service account, joins to
      // source_attribution_v3 in BigQuery and returns small aggregates. Period = ?since / ?until (default FY26-27 H1).
      if (me.role !== 'admin') return res.status(403).json({ ok: false, error: 'Admin only' })
      const q = req.query || {}
      const since = /^\d{4}-\d{2}-\d{2}$/.test(q.since || '') ? q.since : '2026-04-01'
      const until = /^\d{4}-\d{2}-\d{2}$/.test(q.until || '') ? q.until : '2026-09-30'
      // Apr-Aug month tabs have no Prospect ID column; the consolidated "FY 2027" tab does (often blank), plus
      // the student's Leverage email and STP id, which resolve to a prospect through the enrolled-students table.
      const token = await sheetsWriteToken()
      const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
      const acRows = []
      const tabInfo = {}
      const monthsSeen = new Set()
      for (const t of ['FY 2027', "Aug'2026", "Sep'2026", 'Oct Live 2026']) {
        const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${CIB_SHEET_ID}/values/${encodeURIComponent("'" + t + "'")}!A1:Z8000`, { headers: { Authorization: `Bearer ${token}` } })
        const d = await r.json().catch(() => ({}))
        if (!r.ok || !Array.isArray(d.values) || d.values.length < 2) { tabInfo[t] = { error: (d.error && d.error.message) || ('HTTP ' + r.status) }; continue }
        const head = d.values[0].map(h => String(h || '').trim().toLowerCase().replace(/\s+/g, ' '))
        const find = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i } return -1 }
        const iType = find('ac/ vas', 'ac/vas'), iPid = find('prospect id'), iMail = find('student leverage email id', 'student leverage mail'), iStp = find('stp'), iMonth = find('month'), iYear = find('year'), iAmt = find('net cib - as per fin sheet', 'cib amount', 'net cib')
        if (iType < 0 || iMonth < 0) { tabInfo[t] = { error: 'headers: ' + head.join('|') }; continue }
        let ac = 0, vas = 0, skippedDupMonth = 0
        const perMonth = {}
        const tabMonths = new Set()
        const rowsHere = []
        for (const row of d.values.slice(1)) {
          const type = String((row && row[iType]) || '').trim().toUpperCase()
          if (type === 'VAS') { vas++; continue }
          if (type !== 'AC') continue
          const mt = String((row && row[iMonth]) || '').trim().toLowerCase()
          const m = mt.match(/^([a-z]{3})/)
          if (!m || !MONTHS[m[1]]) continue
          const ym = mt.match(/(\d{4}|\d{2})\s*$/)
          const yRaw = ym ? ym[1] : String((iYear >= 0 && row[iYear]) || '').trim()
          const yy = /^\d{4}$/.test(yRaw) ? yRaw : /^\d{2}$/.test(yRaw) ? '20' + yRaw : '2026'
          const mk = yy + '-' + String(MONTHS[m[1]]).padStart(2, '0')
          tabMonths.add(mk)
          const pid = String((iPid >= 0 && row[iPid]) || '').trim().toLowerCase()
          rowsHere.push({ mk, pid: /^[0-9a-f-]{36}$/.test(pid) ? pid : '',
            email: String((iMail >= 0 && row[iMail]) || '').trim().toLowerCase().replace(/['|~]/g, ''),
            stp: String((iStp >= 0 && row[iStp]) || '').trim().toLowerCase().replace(/['|~]/g, ''), dt: mk + '-15',
            amt: (() => { const n = parseFloat(String((iAmt >= 0 && row[iAmt]) || '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : 0 })() })
        }
        for (const x of rowsHere) {
          if (monthsSeen.has(x.mk)) { skippedDupMonth++; continue }
          acRows.push(x); ac++; perMonth[x.mk] = (perMonth[x.mk] || 0) + 1
        }
        for (const mk of tabMonths) monthsSeen.add(mk)
        tabInfo[t] = { acRows: ac, vasRows: vas, acPerMonth: perMonth, skippedAlreadyInEarlierTab: skippedDupMonth, withPidInSheet: acRows.filter(x => x.pid).length }
      }
      // Finance's "AC full sale" = unique AC student whose cash-in across the period is above Rs 1.5L (STP, else email).
      const FULL_SALE_MIN = 150000
      const keyOf = x => (x.stp && x.stp !== '#n/a' ? 'stp:' + x.stp : x.email ? 'em:' + x.email : x.pid ? 'pid:' + x.pid : '')
      const stu = new Map()
      for (const x of acRows) {
        const k = keyOf(x); if (!k) continue
        const e = stu.get(k) || { sum: 0, pid: '', email: '', stp: '', done: false }
        stu.set(k, e)
        if (x.pid && !e.pid) e.pid = x.pid
        if (x.email && !e.email) e.email = x.email
        if (x.stp && !e.stp) e.stp = x.stp
      }
      const saleRows = []
      const uniqApSep = new Set()
      let cashApSep = 0
      for (const x of acRows.slice().sort((p, q) => (p.mk < q.mk ? -1 : p.mk > q.mk ? 1 : 0))) {
        const k = keyOf(x); if (!k) continue
        const e = stu.get(k)
        e.sum += x.amt
        if (x.mk <= '2026-09') { uniqApSep.add(k); cashApSep += x.amt }
        if (!e.done && e.sum > FULL_SALE_MIN) { e.done = true; saleRows.push({ pid: e.pid, email: e.email, stp: e.stp, dt: x.mk + '-15', mk: x.mk }) }
      }
      const acRecon = {
        acRowsAprSep: acRows.filter(x => x.mk <= '2026-09').length,
        uniqueStudentsAprSep: uniqApSep.size,
        fullSaleStudentsAprSep: saleRows.filter(r => r.mk <= '2026-09').length,
        fullSaleStudentsToDate: saleRows.length,
        cashInAprSepCr: Math.round(cashApSep / 1e5) / 100,
      }
      const acBlob = saleRows.map(r => (r.pid ? 'p' + r.pid : r.email ? 'e' + r.email : r.stp ? 's' + r.stp : 'x') + '~' + r.dt.slice(2, 4) + r.dt.slice(5, 7)).join('|')
      const salesCte = `acraw AS (
        SELECT off AS idx, SUBSTR(SPLIT(x, '~')[OFFSET(0)], 1, 1) AS kt, SUBSTR(SPLIT(x, '~')[OFFSET(0)], 2) AS kv,
          DATE(2000 + CAST(SUBSTR(SPLIT(x, '~')[OFFSET(1)], 1, 2) AS INT64), CAST(SUBSTR(SPLIT(x, '~')[OFFSET(1)], 3, 2) AS INT64), 15) AS d
        FROM UNNEST(SPLIT('${acBlob}', '|')) AS x WITH OFFSET off
      ),
      enr AS (
        SELECT LOWER(CAST(prospect_id AS STRING)) AS pr, LOWER(leverage_email) AS em, LOWER(user_code) AS uc
        FROM \`leverage_direct.enrolled_students_funnel_v2\` WHERE prospect_id IS NOT NULL
      ),
      enr_em AS (SELECT em, ANY_VALUE(pr) AS pr FROM enr WHERE em IS NOT NULL AND em != '' GROUP BY em),
      enr_uc AS (SELECT uc, ANY_VALUE(pr) AS pr FROM enr WHERE uc IS NOT NULL AND uc != '' GROUP BY uc),
      acres AS (
        SELECT a.d, a.idx, a.kt = 'p' AS m_sheet, (a.kt = 'e' AND e1.pr IS NOT NULL) AS m_email, (a.kt = 's' AND e2.pr IS NOT NULL) AS m_stp,
          IF(a.kt = 'p', a.kv, COALESCE(e1.pr, e2.pr, CONCAT('unresolved_', CAST(a.idx AS STRING)))) AS rp
        FROM acraw a LEFT JOIN enr_em e1 ON a.kt = 'e' AND e1.em = a.kv LEFT JOIN enr_uc e2 ON a.kt = 's' AND e2.uc = a.kv
      ),
      sales AS (
        SELECT 'SR' AS typ, LOWER(CAST(prospect_id AS STRING)) AS pid, MIN(DATE(DepositMade)) AS d
        FROM \`leverage_direct.enrolled_students_funnel_v2\`
        WHERE DATE(DepositMade) >= DATE '${since}' GROUP BY 2
        UNION ALL
        SELECT 'AC', rp, MIN(d) FROM acres WHERE d >= DATE '${since}' GROUP BY rp
      )`
      const baseCtes = `${salesCte},
      opps AS (
        SELECT opportunity_id AS oid, LOWER(CAST(prospectid AS STRING)) AS pid, DATE(opportunity_created_date) AS cd,
          opportunity_opted_by AS team, source AS src,
          (last_disposition_from_futwork IS NOT NULL OR last_disposition_ai_futwork IS NOT NULL OR last_disposition_from_superbot IS NOT NULL) AS queued
        FROM \`leverage_direct.source_attribution_v3\`
      ),
      ql AS (
        SELECT DISTINCT opportunity_id_futwork AS oid FROM \`leverage_direct.lsq_activities_futwork\`
        WHERE LOWER(note) LIKE '%post%' AND (disposition IN ('Interested in Call Back','Interested Post 2025 Intakes','Interested spoken to parents','Discover Future Intent','Interested in 2026 Intakes','Interested in 2027 Intakes','Low Intent Lead','Call Transferred To Counsellor') OR LOWER(disposition) LIKE 'interested in ivy%' OR LOWER(disposition) LIKE 'interested in pathway%')
        UNION DISTINCT
        SELECT DISTINCT opportunity_id FROM \`leverage_direct.lsq_activities_futwork_ai\`
        WHERE LOWER(notes) LIKE '%post%' AND (disposition IN ('Interested in Callback','Interested Post 2025 Intakes','Interested spoken to parents','Discover Future Intent','Low Intent Lead','Interested in 2026 Intakes','Interested in 2027 Intakes','Call Transferred To Counsellor') OR LOWER(disposition) LIKE 'interested in ivy%' OR LOWER(disposition) LIKE 'interested in pathway%')
      ),
      fwf AS (
        SELECT oid, MIN(ts) AS ts FROM (
          SELECT opportunity_id_futwork AS oid, TIMESTAMP(activity_creation_date) AS ts FROM \`leverage_direct.lsq_activities_futwork\`
          UNION ALL SELECT opportunity_id, TIMESTAMP(activity_creation_date) FROM \`leverage_direct.lsq_activities_futwork_ai\`
        ) GROUP BY oid
      ),
      flf AS (
        SELECT LOWER(CAST(prospectid AS STRING)) AS pid, MIN(TIMESTAMP(activity_creation_date)) AS ts
        FROM \`leverage_direct.lsq_outbound_phone_call_activity\` GROUP BY pid
      ),
      routed AS (
        SELECT o.oid, o.pid, o.cd, o.team, o.src, (o.queued OR q.oid IS NOT NULL) AS queued, (q.oid IS NOT NULL) AS isql,
          CASE WHEN o.team = 'Offline Team' AND NOT (o.queued OR q.oid IS NOT NULL) THEN '1 Offline D2F'
               WHEN o.team = 'Online Team' AND (o.queued OR q.oid IS NOT NULL) THEN '2 Online via Futwork'
               WHEN o.team = 'Offline Team' AND (o.queued OR q.oid IS NOT NULL) THEN '3 Online to offline (Futwork, offline team)'
               WHEN o.team = 'Online Team' AND NOT (o.queued OR q.oid IS NOT NULL) THEN '4 Online D2F'
               ELSE '5 Unassigned / other' END AS route,
          CASE WHEN o.team = 'Offline Team' AND (o.queued OR q.oid IS NOT NULL) THEN
            CASE WHEN fl.ts IS NULL THEN 'c no floor call recorded'
                 WHEN fw.ts IS NULL OR fl.ts <= fw.ts THEN 'b floor called first'
                 ELSE 'a Futwork called first, then floor' END
               WHEN o.team IS NULL OR o.team NOT IN ('Online Team', 'Offline Team') THEN IF(LOWER(o.src) = 'referral', 'y Referral', 'z Other sources')
          END AS r3
        FROM opps o LEFT JOIN ql q ON q.oid = o.oid LEFT JOIN fwf fw ON fw.oid = o.oid LEFT JOIN flf fl ON fl.pid = o.pid
      )`
      const opts = { maxBytes: 60_000_000_000, mode: 'route_funnel', dashboardId: 'settings', userEmail: me.email }
      const leadsSql = `WITH ${baseCtes}
        SELECT route, COALESCE(r3, '') AS r3, COUNT(*) AS leads, COUNTIF(queued) AS queued, COUNTIF(isql) AS qls
        FROM routed WHERE cd BETWEEN DATE '${since}' AND DATE '${until}' GROUP BY route, r3 ORDER BY route, r3`
      const salesSql = `WITH ${baseCtes},
      mapped AS (
        SELECT s.typ, s.pid, s.d, r.route, r.r3, r.cd, r.isql,
          ROW_NUMBER() OVER (PARTITION BY s.typ, s.pid ORDER BY IF(r.cd <= s.d, 0, 1), ABS(DATE_DIFF(s.d, r.cd, DAY))) AS rn
        FROM sales s LEFT JOIN routed r ON r.pid = s.pid
      )
      SELECT typ, COALESCE(route, '0 Unmatched') AS route, COALESCE(r3, '') AS r3,
        (cd BETWEEN DATE '${since}' AND DATE '${until}') AS lead_in_period,
        (d <= DATE '${until}') AS sale_in_period, COUNT(*) AS sales, COUNTIF(isql) AS sales_with_ql
      FROM mapped WHERE rn = 1 GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5`
      const diagSql = `WITH ${salesCte}, x AS (SELECT 1) SELECT COUNT(*) AS ac_rows, COUNTIF(m_sheet) AS by_sheet, COUNTIF(m_email) AS by_email, COUNTIF(m_stp) AS by_stp, COUNTIF(NOT m_sheet AND NOT m_email AND NOT m_stp) AS unresolved FROM acres`
      const [leads, sales, diag] = await Promise.all([bq.bigQuerySelect(leadsSql, opts), bq.bigQuerySelect(salesSql, opts), bq.bigQuerySelect(diagSql, opts)])
      return res.status(200).json({ ok: true, since, until, tabInfo, acRowsTotal: acRows.length, acRecon, acResolution: diag.rows && diag.rows[0], leads: leads.rows, sales: sales.rows })
    }
    if (mode === 'sr_revenue_fill') {
      // Month = the current IST month unless ?month=YYYY-MM is given; ?dryRun=1 reads and computes but never writes.
      const q = req.query || {}
      const istNow = new Date(Date.now() + 5.5 * 3600 * 1000)
      const month = /^\d{4}-\d{2}$/.test(q.month || '') ? q.month : istNow.toISOString().slice(0, 7)
      const [yy, mm] = month.split('-').map(Number)
      const first = month + '-01'
      const last = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10) // last day of that month
      const todayUtc = new Date().toISOString().slice(0, 10)
      const until = last < todayUtc ? last : todayUtc
      const dry = String(q.dryRun || '') === '1'
      const depSql = `SELECT LOWER(REGEXP_REPLACE(TRIM(coach_email), r'\\+[^@]*@', '@')) AS e, COUNT(DISTINCT user_id_uuid) AS n
        FROM \`leverage_direct.enrolled_students_funnel_v2\`
        WHERE DATE(DepositMade) BETWEEN '${first}' AND '${until}' GROUP BY e`
      const ovSql = `SELECT SUM(count_deposit_snapshot) AS d FROM \`chatbot_marketing.marketing_table_v1\`
        WHERE DATE(date_of_transaction) BETWEEN '${first}' AND '${until}'`
      const opts = { maxBytes: 5_000_000_000, mode: 'sr_revenue_fill', dashboardId: 'settings', userEmail: me.email }
      const [dep, ov] = await Promise.all([bq.bigQuerySelect(depSql, opts), bq.bigQuerySelect(ovSql, opts)])
      const byEmail = new Map()
      let depositsTotal = 0
      for (const r of dep.rows || []) {
        const n = Number(r.n) || 0
        depositsTotal += n
        if (r.e) byEmail.set(r.e, (byEmail.get(r.e) || 0) + n)
      }
      const overallDeposits = Number((ov.rows && ov.rows[0] && ov.rows[0].d) || 0)

      const token = await sheetsWriteToken()
      const tab = encodeURIComponent("'" + SR_REVENUE_TAB + "'")
      const readG = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SR_REVENUE_SHEET_ID}/values/${tab}!G3:G2000`, { headers: { Authorization: `Bearer ${token}` } })
      const gd = await readG.json().catch(() => ({}))
      if (!readG.ok) return res.status(502).json({ ok: false, error: 'Could not read column G: ' + (gd.error?.message || readG.status) })
      const emails = (gd.values || []).map(r => String((r && r[0]) || '').trim().toLowerCase().replace(/\+[^@]*@/, '@'))
      const used = new Set()
      const values = emails.map(e => {
        if (!e) return ['']
        used.add(e)
        return [(byEmail.get(e) || 0) * SR_REVENUE_PER_DEPOSIT]
      })
      // --- AC / VAS revenue from the CIB workbook. A failure here never blocks the SR column (O). ---
      const normEmail = v => String(v || '').trim().toLowerCase().replace(/\+[^@]*@/, '@')
      const numOf = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : 0 }
      let cib = null, cibError = null
      try {
        const mon = MON_ABBR[mm - 1]
        const candidates = [`${mon} Live ${yy}`, `${mon}'${yy}`]
        let rowsIn = null, tabUsed = null, lastErr = ''
        for (const t of candidates) {
          const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${CIB_SHEET_ID}/values/${encodeURIComponent("'" + t + "'")}!A1:Z6000`, { headers: { Authorization: `Bearer ${token}` } })
          const d = await r.json().catch(() => ({}))
          if (r.ok && Array.isArray(d.values) && d.values.length > 1) { rowsIn = d.values; tabUsed = t; break }
          lastErr = (d.error && d.error.message) || ('HTTP ' + r.status)
        }
        if (!rowsIn) throw new Error('Could not read the CIB tab (' + candidates.join(' / ') + '): ' + lastErr + ' -- is the workbook shared with ' + process.env.GOOGLE_SHEETS_CLIENT_EMAIL + '?')
        const head = rowsIn[0].map(h => String(h || '').trim().toLowerCase())
        const iCib = head.indexOf('cib amount'), iCoach = head.indexOf('coach'), iType = head.indexOf('ac/vas')
        if (iCib < 0 || iCoach < 0 || iType < 0) throw new Error('CIB tab headers changed (need "CIB Amount", "Coach", "AC/VAS"); found: ' + head.join(' | '))
        const acBy = new Map(), vasBy = new Map()
        let acRaw = 0, vasRaw = 0, acRows = 0, vasRows = 0, skippedRows = 0
        for (const r of rowsIn.slice(1)) {
          const type = String((r && r[iType]) || '').trim().toUpperCase()
          const e = normEmail(r && r[iCoach])
          const amt = numOf(r && r[iCib])
          if (!e || !amt || (type !== 'AC' && type !== 'VAS')) { if (e || amt) skippedRows++; continue }
          if (type === 'AC') { acBy.set(e, (acBy.get(e) || 0) + amt); acRaw += amt; acRows++ }
          else { vasBy.set(e, (vasBy.get(e) || 0) + amt); vasRaw += amt; vasRows++ }
        }
        const acVals = emails.map(e => e ? [Math.round((acBy.get(e) || 0) * AC_REFUND_FACTOR)] : [''])
        const vasVals = emails.map(e => e ? [Math.round((vasBy.get(e) || 0) * VAS_REFUND_FACTOR)] : [''])
        const inSheet = new Set(emails.filter(Boolean))
        const acMissing = [...acBy.entries()].filter(([e]) => !inSheet.has(e)).map(([e, v]) => ({ email: e, cib: Math.round(v) }))
        const vasMissing = [...vasBy.entries()].filter(([e]) => !inSheet.has(e)).map(([e, v]) => ({ email: e, cib: Math.round(v) }))
        const sumMapped = (m) => [...m.entries()].filter(([e]) => inSheet.has(e)).reduce((a, [, v]) => a + v, 0)
        cib = {
          tabUsed, acVals, vasVals, acRows, vasRows, skippedRows,
          acCibTotal: Math.round(acRaw), vasCibTotal: Math.round(vasRaw),
          acRevenueMapped: Math.round(sumMapped(acBy) * AC_REFUND_FACTOR), vasRevenueMapped: Math.round(sumMapped(vasBy) * VAS_REFUND_FACTOR),
          acNotInSheet: acMissing, vasNotInSheet: vasMissing,
        }
      } catch (e) { cibError = String((e && e.message) || e) }
      let existingPQ = null
      if (cib) {
        const pq = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SR_REVENUE_SHEET_ID}/values/${tab}!P3:Q${emails.length + 2}`, { headers: { Authorization: `Bearer ${token}` } })
        const pqd = await pq.json().catch(() => ({}))
        existingPQ = (pqd.values || []).reduce((a, r) => a + (r || []).filter(c => String(c || '').trim() !== '').length, 0)
      }
      const notInSheet = [...byEmail.entries()].filter(([e]) => !used.has(e)).map(([e, n]) => ({ email: e, deposits: n }))
      const inSheetDeposits = depositsTotal - notInSheet.reduce((a, x) => a + x.deposits, 0)
      const out = {
        ok: true, month, window: { from: first, to: until }, dryRun: dry,
        depositsTotal, overallDeposits, matchesOverall: depositsTotal === overallDeposits,
        sheetRows: emails.filter(Boolean).length, coachesWithDeposits: byEmail.size,
        depositsMappedToSheet: inSheetDeposits, notInSheet,
        totalSrRevenue: inSheetDeposits * SR_REVENUE_PER_DEPOSIT,
        acVas: cib ? {
          tab: cib.tabUsed, acRows: cib.acRows, vasRows: cib.vasRows, skippedRows: cib.skippedRows,
          acCibTotal: cib.acCibTotal, vasCibTotal: cib.vasCibTotal,
          acRevenueMapped: cib.acRevenueMapped, vasRevenueMapped: cib.vasRevenueMapped,
          acNotInSheet: cib.acNotInSheet, vasNotInSheet: cib.vasNotInSheet,
          existingNonEmptyInPQ: existingPQ,
        } : { error: cibError },
      }
      // 2026-10-17: the sheet now computes O (via a Connected Sheet), P and Q (IMPORTRANGE + SUMIFS) and the
      // Missing coaches tab itself, so this mode must NEVER overwrite them again. It stays as a read-only
      // reconciliation check (dryRun or default); a real write needs an explicit ?force=1.
      if (dry || String(q.force || '') !== '1') return res.status(200).json({ ...out, wrote: false, note: 'Read-only. The sheet computes these columns itself; pass force=1 only to overwrite them with values.' })
      const rng = c => decodeURIComponent(tab) + '!' + c + '3:' + c + (values.length + 2)
      const data = [{ range: rng('O'), values }]
      if (cib) { data.push({ range: rng('P'), values: cib.acVals }, { range: rng('Q'), values: cib.vasVals }) }
      const w = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SR_REVENUE_SHEET_ID}/values:batchUpdate`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valueInputOption: 'RAW', data }),
      })
      if (!w.ok) {
        const e = await w.json().catch(() => ({}))
        return res.status(502).json({ ...out, ok: false, error: 'Could not write columns: ' + (e.error?.message || w.status) })
      }
      // "Missing coaches" tab: coaches with sales or deposits this month who are not in Team Mapping column G, with their
      // revenue, so nothing is silently dropped. Created on first use; rewritten every run. Never blocks O / P / Q.
      let missingTab = null
      try {
        const MISS = 'Missing coaches'
        const meta = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SR_REVENUE_SHEET_ID}?fields=sheets.properties.title`, { headers: { Authorization: `Bearer ${token}` } })
        const md = await meta.json().catch(() => ({}))
        if (!(md.sheets || []).some(sh => sh.properties && sh.properties.title === MISS)) {
          await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SR_REVENUE_SHEET_ID}:batchUpdate`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ requests: [{ addSheet: { properties: { title: MISS } } }] }),
          })
        }
        const rowsBy = new Map()
        const row = e => { if (!rowsBy.has(e)) rowsBy.set(e, { ac: 0, vas: 0, dep: 0 }); return rowsBy.get(e) }
        if (cib) {
          for (const x of cib.acNotInSheet) row(x.email).ac = x.cib
          for (const x of cib.vasNotInSheet) row(x.email).vas = x.cib
        }
        for (const x of notInSheet) row(x.email).dep = x.deposits
        const grid = [['Coach email', 'AC CIB (Rs)', 'AC revenue (CIB x 0.90)', 'VAS CIB (Rs)', 'VAS revenue (CIB x 0.95)', 'SR deposits', 'SR revenue (deposits x 2,50,000)', 'Month', 'Updated (IST)']]
        const stamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16)
        for (const [e, v] of [...rowsBy.entries()].sort((a, b) => (b[1].ac + b[1].vas) - (a[1].ac + a[1].vas))) {
          grid.push([e, v.ac, Math.round(v.ac * AC_REFUND_FACTOR), v.vas, Math.round(v.vas * VAS_REFUND_FACTOR), v.dep, v.dep * SR_REVENUE_PER_DEPOSIT, month, stamp])
        }
        if (grid.length === 1) grid.push(['None this month -- every coach with sales is in Team Mapping', '', '', '', '', '', '', month, stamp])
        const miss = encodeURIComponent("'" + MISS + "'")
        await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SR_REVENUE_SHEET_ID}/values/${miss}!A1:I500:clear`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
        const mw = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SR_REVENUE_SHEET_ID}/values/${miss}!A1:I${grid.length}?valueInputOption=RAW`, {
          method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ values: grid }),
        })
        missingTab = mw.ok ? { rows: grid.length - 1 } : { error: 'HTTP ' + mw.status }
      } catch (e) { missingTab = { error: String((e && e.message) || e) } }
      return res.status(200).json({ ...out, wroteRows: values.length, wroteColumns: cib ? 'O,P,Q' : 'O', missingTab })
    }
    if (mode === 'call_nps_sync') {
      const { supabaseAdmin } = await import('../lib/auth.mjs')
      const crypto = await import('crypto')
      const q = req.query || {}
      const since = isIsoDate(q.since) ? q.since : istDateOffset(-3)
      const until = isIsoDate(q.until) ? q.until : istDateOffset(0)
      if (since > until) return res.status(400).json({ error: 'since must be on or before until' })
      if ((new Date(until) - new Date(since)) / 86400000 > 40) {
        return res.status(400).json({ error: 'Window too large for one call -- sync at most 40 days at a time.' })
      }
      const out = await bq.bigQuerySelectAll(callNpsSql(since, until), {
        maxBytes: 5_000_000_000, mode: 'call_nps_sync', dashboardId: 'coach_nps', userEmail: me.email,
      })
      const rows = out.rows || []
      const syncId = crypto.randomUUID()
      const syncedAt = new Date().toISOString()
      const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
      const payload = rows.map(r => ({
        stage: 'pre',
        id: num(r.id),
        rated_at: r.rated_at || null,
        rated_date: r.rated_date,
        coach_email: r.coach_email,
        coach_name: r.coach_name || null,
        coach_id: num(r.coach_id),
        rating: num(r.rating),
        student_id: r.student_id || null,
        prospect_id: r.prospect_id || null,
        opportunity_id: r.opportunity_id || null,
        call_id: r.call_id || null,
        call_type: r.call_type || null,
        call_status: r.call_status || null,
        source: r.source || null,
        duration: num(r.duration),
        review: r.review || null,
        rating_url: r.rating_url || null,
        sync_id: syncId,
        synced_at: syncedAt,
      })).filter(p => p.id !== null && p.rating !== null && p.rated_date && p.coach_email)
      try {
        await upsertBatchesConcurrent(supabaseAdmin, 'call_nps_feed', payload, 500, 4)
      } catch (err) {
        return res.status(502).json({ configured: true, ok: false, error: String((err && err.message) || err), rowCount: payload.length })
      }
      return res.status(200).json({ configured: true, ok: true, rowCount: payload.length, since, until, syncId, syncedAt, totalBytesProcessed: out.totalBytesProcessed })
    }
    // Mirrors the "Overall" BigQuery saved query into overall_bq_daily (and its
    // pre-aggregated companion overall_bq_daily_agg), row for row -- the exact
    // same pipeline .github/workflows/overall-bq-sync.yml's standalone Python
    // script already runs, ported here so cron-job.org (a real, per-minute-
    // precise scheduler) can trigger it by hitting a URL, instead of relying on
    // GitHub Actions' own scheduler -- which was confirmed, live, to silently
    // DROP scheduled runs on this repo rather than merely run them late (see
    // CLAUDE.md, 2026-09-05). The GitHub workflow itself is kept as a manual
    // (workflow_dispatch-only) fallback, not deleted.
    if (mode === 'overall_bq_sync') {
      const { supabaseAdmin } = await import('../lib/auth.mjs')
      const crypto = await import('crypto')

      // Self-continuation state. Absent on the very first call (from
      // cron-job.org or a manual trigger) -- a fresh syncId/syncedAt get
      // minted then. Present on a call this same endpoint made to itself,
      // carrying exactly which raw-table batch to resume from so every
      // invocation within one logical sync writes under the SAME sync_id
      // (otherwise the eventual prune would delete the earlier chunks' own
      // freshly-written rows).
      //
      // Why re-query BigQuery on every chunk instead of passing the
      // remaining rows through the request body: ~380k records serialised as
      // JSON would be tens of MB, real risk of exceeding Vercel's request
      // body limit and slow to transmit either way. The query itself is
      // cheap (~50MB, a few cents at most even run several times over) and
      // 100% deterministic -- same query, same grouping/sort/dedup logic
      // below -- so re-deriving the full `records` array each call and just
      // resuming the WRITE loop from a small integer offset is far simpler
      // and safer than trying to move the data itself between invocations.
      const contSyncId = (req.body && req.body.syncId) || null
      const contStartBatch = Number((req.body && req.body.startBatch) || 0)

      const out = await bq.bigQuerySelectAll(OVERALL_BQ_SQL, {
        maxBytes: 5_000_000_000, mode: 'overall_bq_sync', dashboardId: 'overall_bigquery', userEmail: me.email,
      })
      const rows = out.rows || []
      // Schema drift guard -- refuse to write mismatched data rather than
      // silently feeding the dashboard columns it doesn't expect.
      const gotFields = (out.fields || []).map(f => f.name)
      if (JSON.stringify(gotFields) !== JSON.stringify(OVERALL_BQ_EXPECTED_FIELDS)) {
        return res.status(502).json({
          configured: true, ok: false,
          error: 'Schema drift: BigQuery returned ' + JSON.stringify(gotFields) + ' but this sync and overall_bq_daily are built for ' + JSON.stringify(OVERALL_BQ_EXPECTED_FIELDS) + '. Refusing to write.',
        })
      }

      // (lead_date, Source, campaign_name) is NOT unique -- the query's CASE
      // collapses several source_1 values into one output Source (2,134 of
      // 2,05,720 rows measured on 2026-08-05 shared a triple). Each row gets a
      // surrogate key: md5 of the triple plus its ordinal within the duplicate
      // group, the group sorted by its own remaining metric values so the same
      // source row keeps the same key across syncs (merge-duplicates then does
      // a real in-place UPDATE instead of orphaning+recreating rows).
      const REMAINING_COLS = [
        'Total Leads Generated', 'floor_queued',
        'Queued on Futwork Human', 'Queued on Futwork AI', 'Queued on Superbot',
        'Futwork Human QL', 'Futwork AI QL', 'Superbot AI QL',
        'Total_Spends',
        'Total Apps', 'Total Offers', 'Total Deposits', 'Total RAUs',
      ]
      const groups = new Map()
      for (const r of rows) {
        const k = r.lead_date + '\x1f' + r.Source + '\x1f' + r.campaign_name
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k).push(r)
      }
      const syncId = contSyncId || crypto.randomUUID()
      const syncedAt = (req.body && req.body.syncedAt) || new Date().toISOString()
      const records = []
      for (const [k, bucket] of groups) {
        const [lead_date, Source, campaign_name] = k.split('\x1f')
        bucket.sort((a, b) => {
          const sa = JSON.stringify(REMAINING_COLS.map(c => a[c]))
          const sb = JSON.stringify(REMAINING_COLS.map(c => b[c]))
          return sa < sb ? -1 : sa > sb ? 1 : 0
        })
        bucket.forEach((r, ordinal) => {
          const seed = [overallBqKeypart(lead_date), overallBqKeypart(Source), overallBqKeypart(campaign_name), String(ordinal)].join('\x1f')
          records.push({
            row_key: crypto.createHash('md5').update(seed).digest('hex'),
            lead_date: r.lead_date, month: r.month, Source: r.Source, Sub_Source: r.Sub_Source, campaign_name: r.campaign_name,
            'Total Leads Generated': r['Total Leads Generated'],
            floor_queued: r.floor_queued,
            'Queued on Futwork Human': r['Queued on Futwork Human'],
            'Queued on Futwork AI': r['Queued on Futwork AI'],
            'Queued on Superbot': r['Queued on Superbot'],
            'Futwork Human QL': r['Futwork Human QL'],
            'Futwork AI QL': r['Futwork AI QL'],
            'Superbot AI QL': r['Superbot AI QL'],
            // Postgres NUMERIC -- a real value round-trips exactly through a JS
            // double same as it did through BigQuery's own FLOAT64 (both IEEE754
            // binary64); only NULL must stay NULL, never coerced to 0.
            Total_Spends: r.Total_Spends == null ? null : String(r.Total_Spends),
            'Total Apps': r['Total Apps'], 'Total Offers': r['Total Offers'],
            'Total Deposits': r['Total Deposits'], 'Total RAUs': r['Total RAUs'],
            lead_date_iso: overallBqIsoDate(r.lead_date),
            sync_id: syncId, synced_at: syncedAt,
          })
        })
      }
      if (records.length !== rows.length) {
        return res.status(502).json({ configured: true, ok: false, error: 'Built ' + records.length + ' records from ' + rows.length + ' rows. Refusing to write.' })
      }
      const badDates = records.filter(r => r.lead_date_iso == null).length
      if (badDates) {
        return res.status(502).json({ configured: true, ok: false, error: badDates + ' row(s) had a lead_date that did not parse as DD-Mon-YYYY. Refusing to write.' })
      }

      // Time-boxed write loop -- confirmed live 2026-09-05 that writing all
      // ~760 batches (even at 16-way concurrency) can take well over Vercel's
      // 60s maxDuration, and a request that runs that long risks being
      // silently retried by something in front of it, racing itself on the
      // same table. 40s leaves real margin for the continuation dispatch +
      // response overhead, same budget-under-ceiling reasoning already used
      // by the LeadSquared bulk-Opportunity-update chain elsewhere in this file.
      // Concurrency confirmed live 2026-09-05 to be the WRONG lever: 16
      // simultaneous upserts against the same table produced a real
      // Supabase-side error -- "canceling statement due to statement
      // timeout" (Postgres code 57014) -- on the very FIRST round, not a
      // Vercel timeout at all. That's lock contention between concurrent
      // ON CONFLICT upserts hitting the same table/index, not a data-volume
      // problem, so more parallelism was making it worse, not faster. 3 at a
      // time, each with its own retry-with-backoff, trades some raw speed
      // for something that actually completes -- and since a slow individual
      // round only means the SAME batch offset gets tried again next call
      // (via the continuation below), being slow here is safe, unlike being
      // wrong.
      const BATCH_SIZE = 500, CONCURRENCY = 3, TIME_BUDGET_MS = 40000
      const totalBatches = Math.ceil(records.length / BATCH_SIZE)
      const START = Date.now()
      let batchIdx = contStartBatch
      let stoppedOnFailure = false
      while (batchIdx < totalBatches) {
        if (Date.now() - START > TIME_BUDGET_MS) break
        const groupEnd = Math.min(batchIdx + CONCURRENCY, totalBatches)
        const slice = []
        for (let b = batchIdx; b < groupEnd; b++) slice.push(records.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE))
        const roundOk = await Promise.all(slice.map(async batch => {
          for (let attempt = 0; attempt < 3; attempt++) {
            const r = await supabaseAdmin('overall_bq_daily', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
              body: JSON.stringify(batch),
            })
            if (r.ok) return true
            if (attempt === 2) return false
            await new Promise(res2 => setTimeout(res2, 1000 * (attempt + 1)))
          }
          return false
        }))
        if (roundOk.every(Boolean)) {
          batchIdx = groupEnd
        } else {
          // A batch in this round never succeeded even after retries --
          // rather than fail the whole sync, stop right here (batchIdx NOT
          // advanced) and let the continuation below try this exact same
          // offset again from a fresh invocation/fresh connections.
          stoppedOnFailure = true
          break
        }
      }

      if (batchIdx < totalBatches) {
        // Not done yet -- hand off the rest to a fresh invocation of this
        // exact same endpoint. Dispatched (not awaited to completion) so this
        // call can return promptly, but given a brief moment to actually
        // leave the process first -- Vercel can freeze a function immediately
        // after it responds, so firing this as truly fire-and-forget risked
        // it never being sent at all.
        let continued = false
        if (process.env.CRON_SECRET) {
          try {
            const proto = req.headers['x-forwarded-proto'] || 'https'
            const selfUrl = proto + '://' + req.headers.host + '/api/crm-leads?source=bigquery&mode=overall_bq_sync'
            fetch(selfUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-cron-secret': process.env.CRON_SECRET },
              body: JSON.stringify({ syncId, syncedAt, startBatch: batchIdx }),
            }).catch(() => {})
            await new Promise(r => setTimeout(r, 300))
            continued = true
          } catch (_) { /* best-effort -- a stalled chain can be resumed manually by POSTing the same {syncId, syncedAt, startBatch} */ }
        }
        return res.status(200).json({ configured: true, ok: true, phase: 'raw', syncId, syncedAt, batchesDone: batchIdx, batchesTotal: totalBatches, stoppedOnFailure, continued })
      }

      // Every raw-table batch is written -- safe to prune now (a chunk that
      // got killed mid-way never reaches this line, so a half-written table
      // never loses rows the way an unconditional prune-every-call would risk).
      await supabaseAdmin(`overall_bq_daily?or=(sync_id.neq.${syncId},sync_id.is.null)`, { method: 'DELETE' })

      // Pre-aggregated day+source companion, built from the SAME records
      // already read above -- no second BigQuery query. This is what makes
      // the dashboard's fast path fast (a few thousand (date, Source) rows for
      // the whole history, instead of one-row-per-campaign growth). Small
      // enough (a few thousand rows) to always fit in a single call's budget,
      // so unlike the raw table above this never needs its own continuation.
      const SUM_FIELDS = [
        'Total Leads Generated', 'floor_queued',
        'Queued on Futwork Human', 'Queued on Futwork AI', 'Queued on Superbot',
        'Futwork Human QL', 'Futwork AI QL', 'Superbot AI QL',
        'Total Apps', 'Total Offers', 'Total Deposits', 'Total RAUs',
      ]
      const agg = new Map()
      for (const r of records) {
        // BigQuery genuinely returns a NULL Source for a small number of rows.
        // overall_bq_daily allows that; the aggregated table's Source is part
        // of its key (NOT NULL), so it's normalised here to match the client's
        // own fallback (mapRow() already turns a blank Source into 'Unknown').
        const src = r.Source || 'Unknown'
        const key = r.lead_date_iso + '|' + src
        let a = agg.get(key)
        if (!a) {
          a = { row_key: (r.lead_date_iso || '') + '|' + src, lead_date_iso: r.lead_date_iso, Source: src, lead_date: r.lead_date, month: r.month, Total_Spends: 0, sync_id: syncId, synced_at: syncedAt }
          for (const f of SUM_FIELDS) a[f] = 0
          agg.set(key, a)
        }
        for (const f of SUM_FIELDS) a[f] += (r[f] || 0)
        if (r.Total_Spends != null) a.Total_Spends += Number(r.Total_Spends) || 0
      }
      const aggRecords = Array.from(agg.values())
      try {
        await upsertBatchesConcurrent(supabaseAdmin, 'overall_bq_daily_agg', aggRecords, 500, 8)
      } catch (e) {
        return res.status(502).json({ configured: true, ok: false, error: String((e && e.message) || e), rowCount: aggRecords.length })
      }
      await supabaseAdmin(`overall_bq_daily_agg?or=(sync_id.neq.${syncId},sync_id.is.null)`, { method: 'DELETE' })

      return res.status(200).json({
        configured: true, ok: true, phase: 'done', rowCount: records.length, aggRowCount: aggRecords.length,
        syncId, syncedAt, totalBytesProcessed: out.totalBytesProcessed,
      })
    }
    if (mode === 'live_ql_daily_bq') {
      // Live QLs "Day on day" table: Queued / DNP per IST day for COMPLETED days, from BigQuery
      // (one query, no LeadSquared calls). Verified 2026-10-31 against the live cards for a whole
      // week: every day matches exactly IF the date is taken as stored -- these two tables keep
      // IST clock time labelled as UTC, so DATE(ts) is already the IST day; converting to IST
      // again shifts events a further 5.5h and wrongly looks like a data gap.
      // BigQuery lags LeadSquared (about 4h seen), so only days strictly before the day of the
      // newest synced event are returned as `days`; the page fills anything later from LeadSquared.
      const istNow = new Date(Date.now() + 330 * 60000)
      const iso = d => d.toISOString().slice(0, 10)
      const addDays = (d, n) => new Date(d.getTime() + n * 86400000)
      const todayD = new Date(iso(istNow) + 'T00:00:00Z')
      const dow = (todayD.getUTCDay() + 6) % 7 // Monday = 0
      const monthStart = new Date(Date.UTC(todayD.getUTCFullYear(), todayD.getUTCMonth(), 1))
      const preset = String((req.query && req.query.date) || 'today')
      const win = {
        today: [todayD, todayD], yesterday: [addDays(todayD, -1), addDays(todayD, -1)],
        this_week: [addDays(todayD, -dow), todayD], last_week: [addDays(todayD, -dow - 7), addDays(todayD, -dow - 1)],
        this_month: [monthStart, todayD],
        last_month: [new Date(Date.UTC(todayD.getUTCFullYear(), todayD.getUTCMonth() - 1, 1)), addDays(monthStart, -1)],
      }[preset] || [todayD, todayD]
      const since = iso(win[0]); const until = iso(win[1])
      const hq = LIVE_QL_CHANNELS.human.queuedNote.replace(/'/g, "''")
      const aq = LIVE_QL_CHANNELS.ai.queuedNote.replace(/'/g, "''")
      const fresh = await bq.bigQuerySelect(
        `SELECT 'h' t, CAST(MAX(DATE(activity_creation_date)) AS STRING) mx FROM leverage_direct.lsq_activities_futwork WHERE DATE(activity_creation_date) >= DATE_SUB(DATE('${iso(todayD)}'), INTERVAL 3 DAY) ` +
        `UNION ALL SELECT 'a', CAST(MAX(DATE(activity_creation_date)) AS STRING) FROM leverage_direct.lsq_activities_futwork_ai WHERE DATE(activity_creation_date) >= DATE_SUB(DATE('${iso(todayD)}'), INTERVAL 3 DAY)`,
        { mode: 'live_ql_daily', dashboardId: 'live_qls', userEmail: me.email })
      const newest = (fresh.rows || []).map(r => r.mx).filter(Boolean).sort()[0] || null // older of the two tables
      const bqThrough = newest ? iso(addDays(new Date(newest + 'T00:00:00Z'), -1)) : null
      const end = bqThrough && bqThrough < until ? bqThrough : until
      let days = {}
      if (bqThrough && since <= end) {
        const out = await bq.bigQuerySelect(
          `SELECT CAST(DATE(activity_creation_date) AS STRING) d, COUNTIF(note = '${hq}') hq, 0 aq, 0 dnp FROM leverage_direct.lsq_activities_futwork WHERE DATE(activity_creation_date) BETWEEN '${since}' AND '${end}' GROUP BY d ` +
          `UNION ALL SELECT CAST(DATE(activity_creation_date) AS STRING), 0, COUNTIF(notes = '${aq}'), COUNTIF(notes = '${aq}' AND LOWER(futworkai_project) LIKE '%dnp%') FROM leverage_direct.lsq_activities_futwork_ai WHERE DATE(activity_creation_date) BETWEEN '${since}' AND '${end}' GROUP BY 1`,
          { mode: 'live_ql_daily', dashboardId: 'live_qls', userEmail: me.email })
        ;(out.rows || []).forEach(r => {
          const d = days[r.d] || (days[r.d] = { humanQueued: 0, aiQueued: 0, aiDnp: 0 })
          d.humanQueued += Number(r.hq) || 0; d.aiQueued += Number(r.aq) || 0; d.aiDnp += Number(r.dnp) || 0
        })
      }
      return res.status(200).json({ date: preset, since, until, bqThrough, days })
    }
    if (mode === 'datasets') {
      const d = await bq.bigQueryDatasets()
      return res.status(200).json({ configured: true, ...d, count: d.datasets.length })
    }
    if (mode === 'query') {
      const sql = (req.body && req.body.sql) || (req.query && req.query.sql) || ''
      const out = await bq.bigQuerySelect(sql, {
        dryRun: String((req.query && req.query.dryRun) || '') === '1',
        maxResults: req.query && req.query.maxResults,
        // Only ever a request for a TIGHTER cap: lib/bigquery.mjs clamps this
        // to BQ_BYTES_CEILING and applies that ceiling when it is absent, so a
        // hand-crafted ?maxBytes can no longer raise the billing ceiling.
        maxBytes: req.query && req.query.maxBytes,
        mode: 'query', dashboardId: 'settings', userEmail: me.email,
      })
      return res.status(200).json({ configured: true, ...out })
    }
    // Default 'ping': a dry run costs zero bytes and zero rupees, but still
    // exercises the whole chain -- refresh token, access token, project, region.
    const t0 = Date.now()
    await bq.bigQuerySelect('SELECT 1', { dryRun: true })
    return res.status(200).json({
      configured: true,
      ok: true,
      projectId: creds.projectId,
      location: creds.location,
      ms: Date.now() - t0,
    })
  } catch (e) {
    return res.status(502).json({ configured: true, ok: false, error: String((e && e.message) || e) })
  }
}

// LeadSquared's own bulk-pagination loops (fetchAllPages, above) can take several
// sequential round-trips for a single load -- explicit maxDuration rather than relying on
// the platform default, same pattern as api/send-report.js / api/ask-ai.mjs.
export const maxDuration = 60

// ---------------------------------------------------------------------------
// B2C CEO dashboard  ->  /api/crm-leads?source=b2c
// Finance owns a Google Sheet ("B2C") with one row per calendar day on the
// Consolidated tab (revenue lines, cost lines, net inflow) plus four monthly
// forecast/actual tabs. The sheet id is deliberately NOT hard-coded here --
// this repo is public and the sheet carries P&L data -- so it is read from the
// admin override app_preferences.sheet_url_b2c, else the B2C_SHEET_URL env.
// ---------------------------------------------------------------------------
const B2C_MONTH_TABS = [
  ['people', 'People'],
  ['operating', 'Operating_Cost'],
  ['corp', 'Corp_Overheads'],
  ['offline', 'Offline (rent, support staff costs, maitenance)'],
];

function b2cSheetId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/\/d\/([A-Za-z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(s) ? s : '';
}

async function getB2CSheetId() {
  try {
    const { supabaseAdmin } = await import('../lib/auth.mjs');
    const r = await supabaseAdmin('app_preferences?select=value&key=eq.sheet_url_b2c&limit=1');
    if (r.ok) {
      const rows = await r.json();
      const id = b2cSheetId(rows[0] && rows[0].value);
      if (id) return id;
    }
  } catch (_) {}
  return b2cSheetId(process.env.B2C_SHEET_URL || '');
}

// '1,23,456' / '(1200)' / 'Rs 40' -> number. Blank or junk -> null, never 0,
// so the UI can tell 'finance has not filled this in yet' from a real zero.
function b2cNum(v) {
  let s = String(v == null ? '' : v).replace(/[^0-9.()-]/g, '').trim();
  if (!s || s === '-' || s === '()' || s === '.') return null;
  let neg = false;
  if (s.charAt(0) === '(' && s.charAt(s.length - 1) === ')') { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[()]/g, '');
  const n = Number(s);
  if (!isFinite(n)) return null;
  return neg ? -n : n;
}

// A cell can legitimately contain a literal newline inside quotes -- e.g. the Daily
// P&L tab's own Operating Cost header spells its formula across two lines in one
// quoted cell. Splitting the whole blob on \r?\n BEFORE parsing quotes (the naive
// approach) tears a row like that in half, corrupting every column index after it.
// This walks the blob and only splits on a newline genuinely OUTSIDE a quoted field,
// so an embedded newline just becomes part of the cell instead of a false row break.
function splitCsvRows(text) {
  const rows = [];
  let cur = '';
  let q = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') { q = !q; cur += ch; continue; }
    if (!q && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      rows.push(cur); cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur) rows.push(cur);
  return rows;
}

// Reads a gviz CSV tab and returns the column index map plus the raw cells.
function b2cRows(csv, cols) {
  const lines = splitCsvRows(csv).filter(function (l) { return l.trim().length > 0 });
  if (lines.length < 2) return { at: {}, rows: [] };
  const header = splitCsvLine(lines[0]).map(function (h) { return h.trim().toLowerCase() });
  const at = {};
  // The sheet decorates some headers with extra text either BEFORE or after the
  // real column name (e.g. 'Offline Revenue (AC+VAS)', or on the daily P&L/cash
  // flow tabs, a hyperlink label prefix like 'Deposit x 70% x 3.5L SR Online
  // Revenue'). Match the exact name first, then a header that STARTS with it
  // (a suffix decoration), then one that ENDS with it (a prefix decoration),
  // then finally a header that merely CONTAINS it anywhere (decoration on
  // BOTH sides -- e.g. 'Actuals PM Cost (Total)', 'AC: 25% of sales / VAS:
  // 95% of revenue Product Operating Cost (AC, VAS)') -- so a column that
  // gains a description around it degrades to a match, never to a silent
  // blank, however it gets decorated.
  Object.keys(cols).forEach(function (k) {
    let i = header.indexOf(cols[k]);
    if (i < 0) i = header.findIndex(function (h) { return h.indexOf(cols[k]) === 0 });
    if (i < 0) i = header.findIndex(function (h) { return h.length >= cols[k].length && h.slice(-cols[k].length) === cols[k]; });
    if (i < 0) i = header.findIndex(function (h) { return h.indexOf(cols[k]) >= 0 });
    at[k] = i;
  });
  return { at: at, rows: lines.slice(1).map(splitCsvLine) };
}

// Real Google Sheet tab names -- Finance's own naming for these two tabs, not
// something we control. Referenced ONLY here (the fetch URL needs the literal
// tab name); nowhere else in the app should these names appear.
const B2C_PNL_SHEET_TAB = 'Daily P&L';
const B2C_CASHFLOW_SHEET_TAB = 'Daily Cash Flow - Ramesh';

// Both tabs carry the same 6 revenue/cost line items plus a grand total and a
// net figure, just under different header wording (see CLAUDE.md for why: the
// P&L tab mixes real actuals with formula estimates and monthly-smoothed
// costs, while the Cash Flow tab is real cash, everything on actuals -- so the
// two tabs' Total/Net columns are named differently on purpose). Both maps
// resolve to the SAME internal keys so one row shape and one set of frontend
// formulas serve both statements.
// The Daily P&L tab split its single SR column into SR Online + SR Offline
// (2026-08). This app's "sr" figure is meant to be the combined total, so the
// P&L map exposes both raw columns and b2cParseDays derives 'sr' as their sum
// -- see the hasSplitSr branch below. Daily Cash Flow was NOT split; its SR
// column is already the combined total, just renamed '(Online)' -> '(Total)'
// in the same pass, which is why 'sr' there is still a direct 1:1 lookup.
//
// Same thing happened to the offline revenue column a few weeks later
// (2026-08, still P&L only -- Cash Flow's 'Offline Revenue (AC+VAS)' is still
// one combined column, confirmed against the live sheet): 'AC Offline
// Revenue' and 'VAS Offline Revenue' are now separate columns, and the old
// combined header was renamed to 'Calculated Offline Revenue' -- which is
// why offRev silently went blank on P&L until this fix (the old '(ac + vas)
// offline revenue' string no longer matches anything). Mirrors the SR
// pattern exactly: raw acOffline/vasOffline are exposed, and hasSplitOffline
// below derives offRev as their sum rather than trusting the sheet's own
// 'Calculated' column (which is kept only as a same-value fallback in case
// the split is ever reverted).
const B2C_PNL_COLS = {
  date: 'date', month: 'month',
  srOnline: 'sr online revenue', srOffline: 'sr offline revenue',
  ac: 'ac online revenue', vas: 'vas online revenue',
  acOffline: 'ac offline revenue', vasOffline: 'vas offline revenue',
  offRev: 'calculated offline revenue', totalRev: 'total revenue',
  // Two new columns Finance added to this tab (2026-09), confirmed against
  // the live sheet -- 'Upskilling Revenue' reads 0 on every day so far but is
  // a real, separate revenue category (not part of the Online/Offline
  // split); 'Corp. Salary' sits alongside the pre-existing 'Corp. Overheads'
  // column and has carried a real, non-zero daily figure since 1 Sep 2026
  // (~2.48L/day). Both are P&L-only -- the Daily Cash Flow tab has neither
  // column at all. Both already flow into the sheet's own Total
  // Revenue/Total Cost/EBITDA columns (which this app always reads directly,
  // never re-derives), so no headline figure was ever wrong -- only the
  // per-line breakdowns (dashboard table + Slack reports) were missing them.
  upskilling: 'upskilling revenue',
  // 'Ancillary Revenue (Commission on Loans & Acco[mmodation])' -- a third new
  // revenue column Finance added (2026-10), confirmed against the live
  // sheet: same pattern as Upskilling -- a once-a-month true-up entry on the
  // LAST day of the month (e.g. 15,36,000 on 31-Jul-2026, 1,32,68,495 on
  // 31-Aug-2026), blank every other day. Already flows into the sheet's own
  // Total Revenue column, so no headline figure was ever wrong -- only the
  // per-line breakdowns were missing it, same as Upskilling/Corp. Salary.
  ancillary: 'ancillary revenue',
  people: 'people cost', pm: 'pm cost', op: 'operating cost',
  offCost: 'offline cost', corp: 'corp. overheads', corpSalary: 'corp. salary',
  totalCost: 'total cost',
  // 'Net Inflow' was renamed to 'EBITDA' in an earlier pass, then split into
  // two real columns (2026-08, confirmed against the live sheet): 'EBITDA
  // Before Corp. Overheads' and 'EBITDA After Corp. Overheads'. 'net' is
  // pinned to the exact 'after corp' string on purpose -- both headers
  // contain 'ebitda' and both start with it, so the generic tiered matcher in
  // b2cRows() would otherwise resolve 'ebitda' ambiguously to whichever of
  // the two comes first in the header row (which was 'Before Corp' -- a real,
  // live bug: every 'net'/EBITDA figure this app has ever shown was silently
  // the BEFORE-corp figure, not the after-corp bottom line the rest of the
  // page implies). ebitdaBeforeCorp is exposed as its own field so the page
  // can show both, never derived from one another.
  //
  // 'EBITDA Before Corp. Overheads' was itself later renamed on the sheet to
  // 'Contribution Profit' (Quantum's own display label was changed to match
  // on 2026-09-17, but that pass deliberately left this lookup key alone
  // since the sheet header hadn't changed YET at that point -- confirmed
  // 2026-10-01 against the live sheet that it since has). Matched on 'profit'
  // specifically, not the whole phrase, so this also survives Finance
  // decorating the header further (e.g. 'Contribution Profit (before Corp.
  // Overheads)') the same way the tiered matcher already tolerates elsewhere
  // in this file. Until this fix, ebitdaBeforeCorp silently read null off the
  // sheet and fell back to net+corp -- algebraically identical to the sheet's
  // own Contribution Profit value, so no wrong number ever actually shipped,
  // just a fragile reliance on a fallback instead of the real column.
  net: 'ebitda after corp. overheads', ebitdaBeforeCorp: 'profit',
};
// sr and offCost were both silently reading null: the sheet's real headers
// are 'Actuals SR Revenue (Online + Offline)' (was mapped to the stale
// '...(Total)' wording) and 'Actuals Experience Centre Cost + Partner
// Payout' (contains no 'offline' text at all, unlike its P&L-tab sibling) --
// confirmed against the live sheet. Both now use a short, stable substring
// so the 4th "contains anywhere" matcher tier (api/crm-leads.js b2cRows())
// finds them regardless of the 'Actuals ...' decoration around them.
const B2C_CASHFLOW_COLS = {
  date: 'date', month: 'month',
  sr: 'sr revenue', ac: 'ac online revenue', vas: 'vas online revenue',
  offRev: 'offline revenue (ac + vas)', totalRev: 'total cash inflow',
  people: 'people cost', pm: 'pm cost', op: 'operating cost',
  offCost: 'experience centre cost', corp: 'corp. overheads',
  totalCost: 'total cash outflow', net: 'net cash inflow',
};
// ebitdaBeforeCorp only ever resolves on P&L (Cash Flow's cols has no such
// key, so at.ebitdaBeforeCorp is undefined there and this stays null on every
// Cash Flow row -- harmless, just never read by anything on that statement).
// upskilling/corpSalary/ancillary are the same story: P&L-only, undefined on Cash Flow.
const B2C_VALUE_KEYS = ['sr', 'ac', 'vas', 'offRev', 'totalRev', 'people', 'pm', 'op', 'offCost', 'corp', 'corpSalary', 'totalCost', 'net', 'ebitdaBeforeCorp', 'upskilling', 'ancillary'];

function b2cParseDays(csv, cols) {
  const parsed = b2cRows(csv, cols);
  const at = parsed.at;
  // True only for the P&L map (which carries srOnline/srOffline instead of a
  // direct 'sr' column) -- Cash Flow's cols has no such keys, so at.srOnline/
  // at.srOffline are both undefined there and this stays false.
  const hasSplitSr = at.srOnline >= 0 || at.srOffline >= 0;
  // Same idea for the offline-revenue split (P&L only, see the comment on
  // B2C_PNL_COLS above) -- Cash Flow's cols has no acOffline/vasOffline keys,
  // so this stays false there and offRev keeps reading its own direct column.
  const hasSplitOffline = at.acOffline >= 0 || at.vasOffline >= 0;
  const days = [];
  let gridFrom = null;
  let gridTo = null;
  for (const row of parsed.rows) {
    const iso = toIso(String(row[at.date] == null ? '' : row[at.date]).trim());
    if (!iso) continue;
    if (!gridFrom) gridFrom = iso;
    gridTo = iso;
    const d = { date: iso, month: String(row[at.month] == null ? '' : row[at.month]).trim() };
    let any = false;
    // Expose the raw online/offline split too (P&L only) so the frontend can
    // show them as separate line items, alongside 'sr' which stays the
    // combined total for both statements (KPI cards, Slack reports, etc).
    const onlineV = at.srOnline >= 0 ? b2cNum(row[at.srOnline]) : null;
    const offlineV = at.srOffline >= 0 ? b2cNum(row[at.srOffline]) : null;
    if (hasSplitSr) {
      d.srOnline = onlineV;
      d.srOffline = offlineV;
      if (onlineV != null || offlineV != null) any = true;
    }
    const acOfflineV = at.acOffline >= 0 ? b2cNum(row[at.acOffline]) : null;
    const vasOfflineV = at.vasOffline >= 0 ? b2cNum(row[at.vasOffline]) : null;
    if (hasSplitOffline) {
      d.acOffline = acOfflineV;
      d.vasOffline = vasOfflineV;
      if (acOfflineV != null || vasOfflineV != null) any = true;
    }
    for (const k of B2C_VALUE_KEYS) {
      let v;
      if (k === 'sr' && hasSplitSr) {
        v = (onlineV == null && offlineV == null) ? null : (onlineV || 0) + (offlineV || 0);
      } else if (k === 'offRev' && hasSplitOffline) {
        v = (acOfflineV == null && vasOfflineV == null) ? null : (acOfflineV || 0) + (vasOfflineV || 0);
      } else {
        v = at[k] >= 0 ? b2cNum(row[at[k]]) : null;
      }
      d[k] = v;
      if (v != null) any = true;
    }
    // 2026-12-10: Contribution Profit leaves out Corp. Salary as well as
    // Corp. Overheads (Shubham Bansal: neither cost is in the team's hands).
    // Finance's own 'profit' column only adds back Corp. Overheads, so it is
    // no longer used; the figure is derived here for every day, every
    // period, from the sheet's own EBITDA (or Revenue - Cost) plus both corp
    // lines. P&L only -- Cash Flow's cols has no corpSalary key.
    if (cols.corpSalary) {
      const base = d.net != null ? d.net
        : (d.totalRev != null || d.totalCost != null) ? (d.totalRev || 0) - (d.totalCost || 0) : null;
      d.ebitdaBeforeCorp = base == null ? null : base + (d.corp || 0) + (d.corpSalary || 0);
    }
    if (any) days.push(d);
  }
  return { days: days, gridFrom: gridFrom, gridTo: gridTo };
}

// Finance rebuilt the Cash Flow statement (2026-09) as a small, already
// pre-aggregated MTD/YTD table on its own dedicated tab literally named 'CF'
// -- confirmed live against the sheet (its full tab list also still has the
// old 'Daily Cash Flow - Ramesh' AND an intermediate 'Daily Cash Flow -
// Final_7 Sep', both untouched -- B2C_CASHFLOW_SHEET_TAB/b2cParseDays above
// still read 'Ramesh' and keep working exactly as before for the on-page
// Cash Flow dashboard and the Gazette). 'CF' has no daily granularity at
// all -- Finance computes MTD/YTD themselves -- so this is read and used
// ONLY by the Cash Flow Slack report (src/lib/b2cReport.js's
// buildB2CCashflowTable / buildB2CCashflowImage), which now shows Finance's
// own numbers verbatim instead of re-deriving Day/MTD/FY from daily rows.
// The user's ask was the exact visual block the sheet itself boxes off in a
// green border, G3:I25. Read as 4 separate small ranges rather than one big
// one, because the sheet's own layout is genuinely 4 distinct pieces --
// a merged title (G3, one cell), a blank spacer row (G4), a 'MTD'/'YTD (From
// 1/4/2026)' group-header row (G5) that only spans columns H/I, and the real
// 'Particulars'/'Amount (INR CR.)' header (G6) -- and the CEO-facing image
// version (buildB2CCashflowImage) needs the title and both header rows kept
// SEPARATE to reproduce the sheet's own two-level header and merged title
// exactly, not concatenated into one line the way the native Slack table's
// single header row already does. Data (G7:I25) is fetched as its own range
// too, since starting a range exactly at the first real data row avoids any
// of gviz's own header-auto-detection ambiguity. Each of the 4 fetches is
// caught in isolation -- a bad range/tab must never take down the P&L/Cash
// Flow/monthly-plan fetches that share fetchB2CData(), and a genuinely
// missing piece just degrades that one piece (see the callers below) rather
// than failing the whole thing.
const B2C_CASHFLOW_STMT_SHEET_TAB = 'CF';
const B2C_CASHFLOW_STMT_TITLE_RANGE = 'G3:I3';
const B2C_CASHFLOW_STMT_GROUP_RANGE = 'G5:I5';
const B2C_CASHFLOW_STMT_SUB_RANGE = 'G6:I6';
const B2C_CASHFLOW_STMT_DATA_RANGE = 'G7:I25';
// 2026-10-09: a second, wider block on the same tab -- Particulars | MTD | H2
// | YTD | H1 (Q:U, same rows 3-25 as G:I above), built by formulas off the
// 'Daily Cash Flow - Final_7 Sep' tab so MTD follows the calendar month by
// itself (see docs/b2c-cf-h1-h2-block.tsv for the exact formulas). Preferred
// whenever it exists and has rows; if it has not been pasted into the sheet
// yet (or is empty) the original 2-column G:I block above is used exactly as
// before, so nothing breaks in the meantime.
const B2C_CASHFLOW_STMT_V2_TITLE_RANGE = 'Q3:U3';
const B2C_CASHFLOW_STMT_V2_GROUP_RANGE = 'Q5:U5';
const B2C_CASHFLOW_STMT_V2_SUB_RANGE = 'Q6:U6';
const B2C_CASHFLOW_STMT_V2_DATA_RANGE = 'Q7:U25';
// The sheet's own bold (and underlined) section-total rows -- confirmed
// 2026-09-10 via a direct XLSX export of this exact tab + cell-style
// inspection (font.bold / font.underline), not guessed from a screenshot.
// Every other row in the range is a plain, unbold, non-underlined line item.
// If Finance ever renames one of these four labels the way the old
// cash-flow tab's own headers have drifted before, that one row silently
// stops rendering bold rather than erroring -- worth a quick check against
// the live sheet if a future report send looks under-formatted.
const B2C_CASHFLOW_STMT_BOLD_LABELS = new Set(['Opening Balance :', 'Cash Inflow', 'Cash Outflow :', 'Closing Balance']);
function b2cOneRow(csv) {
  const lines = splitCsvRows(csv).filter(function (l) { return l.trim().length > 0 });
  return lines.length ? splitCsvLine(lines[0]).map(function (h) { return String(h == null ? '' : h).trim() }) : [];
}
function b2cParseCashflowStatement(titleCsv, groupCsv, subCsv, dataCsv) {
  const title = (b2cOneRow(titleCsv)[0] || '').trim();
  const groupHeader = b2cOneRow(groupCsv); // ['', 'MTD', 'YTD (From 1/4/2026)'] or ['', 'MTD', 'H2 (Oct-Mar)', 'YTD ...', 'H1 (Apr-Sep)']
  const subHeader = b2cOneRow(subCsv); // ['Particulars', 'Amount (INR CR.)', ...]
  const lines = splitCsvRows(dataCsv || '').filter(function (l) { return l.trim().length > 0 });
  // One entry per value column, keyed by what its header says, so a consumer
  // can ask for 'h2' without caring which position the sheet put it in.
  const nCols = Math.max(groupHeader.length, subHeader.length, 3) - 1;
  const keyOf = function (g, i) {
    const u = String(g || '').toUpperCase();
    if (/^MTD/.test(u)) return 'mtd';
    if (/^H2/.test(u)) return 'h2';
    if (/^YTD/.test(u)) return 'ytd';
    if (/^H1/.test(u)) return 'h1';
    return 'c' + i;
  };
  const columns = [];
  for (let i = 1; i <= nCols; i++) {
    columns.push({ key: keyOf(groupHeader[i], i), group: groupHeader[i] || '', sub: subHeader[i] || 'Amount (INR CR.)' });
  }
  const rows = lines.map(splitCsvLine).map(function (cells) {
    const label = String(cells[0] == null ? '' : cells[0]).trim();
    const vals = columns.map(function (c, k) { return b2cNum(cells[k + 1]); });
    const out = { label: label, vals: vals, bold: B2C_CASHFLOW_STMT_BOLD_LABELS.has(label) };
    columns.forEach(function (c, k) { out[c.key] = vals[k]; });
    return out;
  }).filter(function (r) { return r.label; });
  if (!rows.length) return { configured: false, title: title, groupHeader: [], subHeader: [], headerLabels: [], columns: [], rows: [] };
  // Merged single-line header, for the native Slack table -- e.g. 'MTD
  // Amount (INR CR.)' -- byte-identical to what gviz used to auto-merge when
  // this was read as one G5:I25 range (confirmed 2026-09-10).
  const headerLabels = [subHeader[0] || 'Particulars'].concat(columns.map(function (c) {
    return [c.group, c.sub].filter(Boolean).join(' ') || c.key.toUpperCase();
  }));
  return { configured: true, title: title, groupHeader: groupHeader, subHeader: subHeader, headerLabels: headerLabels, columns: columns, rows: rows };
}

// Pure data fetch, no req/res -- factored out of handleB2C so a server-side
// caller with no HTTP request in hand (the b2c_daily_report cron in
// api/send-report.mjs) can get the exact same {pnl, cashFlow, monthly,
// cashflowStatement} shape the CeoB2CDashboard page reads, without going
// through an HTTP round trip (which would also need a session cookie this
// caller doesn't have).
export async function fetchB2CData() {
  const id = await getB2CSheetId();
  if (!id) return { configured: false, pnl: { days: [] }, cashFlow: { days: [] }, monthly: {}, cashflowStatement: { configured: false, headerLabels: [], rows: [] }, cashflowStatementV2: { configured: false, headerLabels: [], rows: [] }, ts: Date.now() };
  const base = 'https://docs.google.com/spreadsheets/d/' + id + '/gviz/tq?tqx=out:csv';
  const grab = async function (u) {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) throw new Error('sheet ' + r.status);
    return r.text();
  };
  // Fetched and caught in isolation, outside the Promise.all below -- a
  // problem reading this new tab (renamed again, transient hiccup) must
  // never take down the P&L/Cash Flow/monthly-plan fetches that share this
  // same function. Each of the 4 small ranges is caught independently too --
  // one missing piece (e.g. the title cell edited away) degrades gracefully
  // rather than losing the whole statement.
  const cfGrab = function (range) { return grab(base + '&sheet=' + encodeURIComponent(B2C_CASHFLOW_STMT_SHEET_TAB) + '&range=' + range).catch(function () { return '' }) };
  const cfStatementPromise = Promise.all([
    cfGrab(B2C_CASHFLOW_STMT_TITLE_RANGE),
    cfGrab(B2C_CASHFLOW_STMT_GROUP_RANGE),
    cfGrab(B2C_CASHFLOW_STMT_SUB_RANGE),
    cfGrab(B2C_CASHFLOW_STMT_DATA_RANGE),
  ]);
  const cfStatementV2Promise = Promise.all([
    cfGrab(B2C_CASHFLOW_STMT_V2_TITLE_RANGE),
    cfGrab(B2C_CASHFLOW_STMT_V2_GROUP_RANGE),
    cfGrab(B2C_CASHFLOW_STMT_V2_SUB_RANGE),
    cfGrab(B2C_CASHFLOW_STMT_V2_DATA_RANGE),
  ]);
  const csvs = await Promise.all([
    grab(base + '&sheet=' + encodeURIComponent(B2C_PNL_SHEET_TAB)),
    grab(base + '&sheet=' + encodeURIComponent(B2C_CASHFLOW_SHEET_TAB)),
  ].concat(
    B2C_MONTH_TABS.map(function (t) { return grab(base + '&sheet=' + encodeURIComponent(t[1])) })
  ));
  const pnl = b2cParseDays(csvs[0], B2C_PNL_COLS);
  const cashFlow = b2cParseDays(csvs[1], B2C_CASHFLOW_COLS);
  const monthly = {};
  B2C_MONTH_TABS.forEach(function (t, i) {
    const p = b2cRows(csvs[i + 2], { month: 'month', actual: 'actual', forecast: 'forecast' });
    monthly[t[0]] = p.rows.map(function (r) {
      return {
        month: String(r[p.at.month] == null ? '' : r[p.at.month]).trim(),
        actual: p.at.actual >= 0 ? b2cNum(r[p.at.actual]) : null,
        forecast: p.at.forecast >= 0 ? b2cNum(r[p.at.forecast]) : null,
      };
    }).filter(function (m) { return m.month });
  });
  const [titleCsv, groupCsv, subCsv, dataCsv] = await cfStatementPromise;
  const [title2, group2, sub2, data2] = await cfStatementV2Promise;
  const cfV2 = b2cParseCashflowStatement(title2, group2, sub2, data2);
  // Two statements, never merged: cashflowStatement is Finance's original
  // MTD / YTD block (G3:I25) exactly as before and feeds the original Cash Flow
  // report versions; cashflowStatementV2 is the wider MTD / H2 / YTD / H1 block
  // (Q3:U25) and feeds only the V2 versions. If the wider block is not in the
  // sheet (or is empty) V2 falls back to the original statement.
  const cashflowStatement = b2cParseCashflowStatement(titleCsv, groupCsv, subCsv, dataCsv);
  const cashflowStatementV2 = (cfV2.configured && cfV2.columns.length >= 4) ? cfV2 : cashflowStatement;
  return { configured: true, pnl: pnl, cashFlow: cashFlow, monthly: monthly, cashflowStatement: cashflowStatement, cashflowStatementV2: cashflowStatementV2, ts: Date.now() };
}

// SR deposits by day from the B2C workbook's PM tab (deposit_date, SR_Online_Revenue,
// SR_Offline_Revenue, columns N to T). Daily P&L's SR Online / SR Offline columns are
// SUMIFS of these by date, so the Daily Report's direct-post check (lib/b2cDailyChecks.mjs)
// compares the two. Returns { 'YYYY-MM-DD': { srOnline, srOffline } }, or null if the tab
// could not be read. deposit_date reads like '24-Nov-26'.
export async function fetchB2CPmSrByDate() {
  try {
    const id = await getB2CSheetId();
    if (!id) return null;
    const r = await fetch('https://docs.google.com/spreadsheets/d/' + id + '/gviz/tq?tqx=out:csv&sheet=PM&range=N1:T20000', { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) return null;
    const p = b2cRows(await r.text(), { date: 'deposit_date', on: 'sr_online_revenue', off: 'sr_offline_revenue' });
    if (!(p.at.date >= 0 && p.at.on >= 0 && p.at.off >= 0)) return null;
    const out = {};
    for (const row of p.rows) {
      const m = String(row[p.at.date] == null ? '' : row[p.at.date]).trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/);
      if (!m) continue;
      const mon = MONTHS[m[2].toLowerCase()];
      if (mon == null) continue;
      const iso = (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + String(mon + 1).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
      const o = out[iso] || (out[iso] = { srOnline: 0, srOffline: 0 });
      o.srOnline += b2cNum(row[p.at.on]) || 0;
      o.srOffline += b2cNum(row[p.at.off]) || 0;
    }
    return out;
  } catch (_) {
    return null;
  }
}

// Full-fidelity B2C Gazette data (2026-08-25 rebuild) -- revenue/cost LINE
// ITEMS with % share (not just totals), a day-by-day series for the dual
// revenue-vs-cost chart, and a fiscal-year YTD rollup (Apr 1 to `until`).
// Reuses fetchB2CData() unchanged -- same source the b2c_daily_report cron
// and the Daily P&L / Cash Flow dashboard pages already read, just summed a
// different way.
const B2C_PNL_LINES = [
  ['SR Online', 'srOnline'], ['AC Online', 'ac'], ['Leverage One Online', 'vas'],
  ['SR Offline', 'srOffline'], ['AC Offline', 'acOffline'], ['Leverage One Offline', 'vasOffline'],
  ['Upskilling', 'upskilling'], ['Ancillary', 'ancillary'],
]
const B2C_CASHFLOW_INFLOW_LINES = [
  ['SR, Online and Offline', 'sr'], ['Actuals AC Online Revenue', 'ac'],
  ['Actuals Leverage One Online Revenue', 'vas'], ['Actuals Offline Revenue, AC and Leverage One', 'offRev'],
]
const B2C_COST_LINES = [
  ['People', 'people'], ['Performance Marketing', 'pm'], ['Product Operating Cost', 'op'],
  ['Offline Cost', 'offCost'], ['Corp. Overheads', 'corp'], ['Corp. Salary', 'corpSalary'],
]
const B2C_CASHFLOW_OUTFLOW_LINES = [
  ['Actuals People Cost, Incl. Corporate', 'people'], ['Actuals PM Cost', 'pm'],
  ['Actuals Operating Cost, AC and Leverage One', 'op'], ['Actuals Experience Centre and Partner Payout', 'offCost'],
  ['Actuals Corp. Overheads', 'corp'],
]
function b2cLineItems(days, lines, totalKey) {
  const sums = {}
  lines.forEach(([, key]) => { sums[key] = 0 })
  let total = 0
  days.forEach(d => {
    lines.forEach(([, key]) => { sums[key] += Number(d[key]) || 0 })
    total += Number(d[totalKey]) || 0
  })
  return lines.map(([label, key]) => ({ label, value: sums[key], share: total > 0 ? (sums[key] / total) * 100 : 0 })).concat([{ label: null, value: total, share: 100, isTotal: true }])
}
export async function fetchB2CGazetteData({ since, until, prevSince, prevUntil }) {
  const data = await fetchB2CData()
  if (!data.configured) return { configured: false }
  const inRange = (days, s, u) => (days || []).filter(d => d.date >= s && d.date <= u)
  const pnlNow = inRange(data.pnl.days, since, until)
  const pnlPrev = inRange(data.pnl.days, prevSince, prevUntil)
  const cfNow = inRange(data.cashFlow.days, since, until)
  const cfPrev = inRange(data.cashFlow.days, prevSince, prevUntil)
  // Fiscal year: Apr 1 of the year `until` falls in (or the prior year if
  // `until` is Jan-Mar) through `until` itself -- same rule CeoB2CDashboard
  // uses for its own YTD box.
  const untilD = new Date(until)
  const fyStartYear = untilD.getMonth() >= 3 ? untilD.getFullYear() : untilD.getFullYear() - 1
  const fyStart = fyStartYear + '-04-01'
  const pnlYtd = inRange(data.pnl.days, fyStart, until)
  const cfYtd = inRange(data.cashFlow.days, fyStart, until)
  return {
    configured: true, since, until, prevSince, prevUntil, fyStart, fyLabel: 'FY ' + fyStartYear + '-' + String(fyStartYear + 1).slice(2),
    pnl: { now: b2cSumRange(data.pnl.days, since, until), prev: b2cSumRange(data.pnl.days, prevSince, prevUntil), lines: b2cLineItems(pnlNow, B2C_PNL_LINES, 'totalRev'), costLines: b2cLineItems(pnlNow, B2C_COST_LINES, 'totalCost'), daySeries: pnlNow, ytd: b2cSumRange(data.pnl.days, fyStart, until) },
    cashFlow: { now: b2cSumRange(data.cashFlow.days, since, until), prev: b2cSumRange(data.cashFlow.days, prevSince, prevUntil), inflowLines: b2cLineItems(cfNow, B2C_CASHFLOW_INFLOW_LINES, 'totalRev'), outflowLines: b2cLineItems(cfNow, B2C_CASHFLOW_OUTFLOW_LINES, 'totalCost'), ytd: b2cSumRange(data.cashFlow.days, fyStart, until) },
  }
}

// Sums a statement's own days over [since,until] inclusive -- both P&L and
// Cash Flow rows normalize down to the same sr/ac/vas/offRev/totalRev/
// totalCost/net/ebitdaBeforeCorp key set (see b2cParseDays above), so one
// summing function covers both statements.
// Null-aware column sum, matching CeoB2CDashboard.jsx's own col() helper --
// a day with no value for this field is skipped rather than treated as 0, so
// the caller can tell "genuinely zero" apart from "the column never resolved".
function b2cCol(days, key) {
  let t = null;
  for (const d of days) { if (d[key] != null) t = (t == null ? 0 : t) + Number(d[key]); }
  return t;
}
function b2cSumRange(days, since, until) {
  const inRange = (days || []).filter(d => d.date >= since && d.date <= until);
  const totalRev = b2cCol(inRange, 'totalRev') || 0;
  const totalCost = b2cCol(inRange, 'totalCost') || 0;
  // Cash Flow's sheet 'net cash inflow' column has never actually resolved
  // (confirmed live -- it summed to exactly 0), which is why the real, live
  // CeoB2CDashboard.jsx already falls back to rev-cost whenever the sheet's
  // own net is null; mirrored here so the Gazette's Cash Flow figures agree
  // with what that page shows. P&L's own net column IS populated, so this
  // fallback never fires there -- the real sheet value is used as-is.
  let net = b2cCol(inRange, 'net');
  if (net == null) net = totalRev - totalCost;
  // Same idea for ebitdaBeforeCorp, which per b2cParseDays' own comment above
  // only ever resolves on P&L -- Cash Flow has no such concept at all, so
  // this always falls back there (net + corp added back).
  let ebitdaBeforeCorp = b2cCol(inRange, 'ebitdaBeforeCorp');
  if (ebitdaBeforeCorp == null) ebitdaBeforeCorp = net + (b2cCol(inRange, 'corp') || 0) + (b2cCol(inRange, 'corpSalary') || 0);
  const sr = b2cCol(inRange, 'sr') || 0;
  const ac = b2cCol(inRange, 'ac') || 0;
  const vas = b2cCol(inRange, 'vas') || 0;
  const offRev = b2cCol(inRange, 'offRev') || 0;
  return { totalRev, totalCost, net, ebitdaBeforeCorp, sr, ac, vas, offRev, days: inRange.length, from: inRange[0]?.date || null, to: inRange[inRange.length - 1]?.date || null };
}

// Condensed MTD-vs-prior-month-same-days snapshot for the Quantum Gazette's
// "Corporate Finance" section -- reuses fetchB2CData() (the same pure
// function api/send-report.mjs's b2c_daily_report cron already calls), just
// summed into a few headline numbers instead of the full per-day grid the
// dashboard renders. "Last complete day" is always yesterday, since a day in
// progress reads as a partial, misleadingly-low number.
export async function fetchB2CSnapshotForGazette() {
  const data = await fetchB2CData();
  if (!data.configured) return { configured: false };
  const today = new Date();
  const iso = d => d.toISOString().slice(0, 10);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const prevMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const prevMonthSameDay = new Date(prevMonthStart);
  prevMonthSameDay.setDate(Math.min(yesterday.getDate(), new Date(today.getFullYear(), today.getMonth(), 0).getDate()))
  const build = statementDays => ({
    lastDay: b2cSumRange(statementDays, iso(yesterday), iso(yesterday)),
    mtd: b2cSumRange(statementDays, iso(monthStart), iso(yesterday)),
    priorMonthSameDays: b2cSumRange(statementDays, iso(prevMonthStart), iso(prevMonthSameDay)),
  })
  return { configured: true, pnl: build(data.pnl.days), cashFlow: build(data.cashFlow.days) };
}

async function handleB2C(req, res, me) {
  const { canAccessDashboard } = await import('../lib/auth.mjs');
  const canPnl = canAccessDashboard(me.role, 'ceo_b2c_pnl');
  const canCashFlow = canAccessDashboard(me.role, 'ceo_b2c_cashflow');
  if (!canPnl && !canCashFlow) return res.status(403).json({ error: 'Forbidden' });
  try {
    const data = await fetchB2CData();
    // The gate above is an OR, so someone granted only ONE of the two statements
    // still reaches this point -- and the raw payload carries both. That meant a
    // viewer granted only Daily Cash Flow could read P&L revenue, cost and EBITDA
    // straight off the API, even though the route guard hides the page itself.
    // Return only the statement(s) the caller is actually entitled to. `monthly`
    // is the shared plan/forecast series both statements render, so it follows
    // either grant.
    return res.status(200).json({
      ...data,
      pnl: canPnl ? data.pnl : { days: [] },
      cashFlow: canCashFlow ? data.cashFlow : { days: [] },
      cashflowStatement: canCashFlow ? data.cashflowStatement : { configured: false, headerLabels: [], rows: [] },
      cashflowStatementV2: canCashFlow ? data.cashflowStatementV2 : { configured: false, headerLabels: [], rows: [] },
    });
  } catch (e) {
    return res.status(502).json({ error: 'sheet fetch failed', detail: String((e && e.message) || e) });
  }
}

// YouTube -- admin-only for now (no dedicated dashboard page exists yet; this
// is the first of the 4 planned Organic/Social Analytics sources, being wired
// up and independently verified before any UI is built on top of it).
async function handleYoutube(req, res, me) {
  const { canAccessDashboard } = await import('../lib/auth.mjs');
  if (!canAccessDashboard(me.role, 'organic_social')) return res.status(403).json({ error: 'Forbidden' });
  const { youtubeCreds, youtubeConfigured, fetchYoutubeChannelStats, fetchYoutubeAnalyticsRange } = await import('../lib/youtube.mjs');
  const creds = youtubeCreds();
  if (!youtubeConfigured(creds)) return res.status(200).json({ configured: false });
  const mode = (req.query && req.query.mode) || 'stats';
  try {
    if (mode === 'stats') {
      const stats = await fetchYoutubeChannelStats(creds);
      return res.status(200).json({ configured: true, stats });
    }
    if (mode === 'range') {
      const since = (req.query && req.query.since) || null;
      const until = (req.query && req.query.until) || null;
      if (!since || !until) return res.status(400).json({ error: 'since and until (YYYY-MM-DD) are required' });
      const range = await fetchYoutubeAnalyticsRange(creds, since, until);
      return res.status(200).json({ configured: true, range });
    }
    return res.status(400).json({ error: 'unknown mode' });
  } catch (e) {
    return res.status(502).json({ error: 'youtube fetch failed', detail: String((e && e.message) || e) });
  }
}

// Instagram -- gated on the Organic & Social dashboard page's own access grant.
async function handleInstagram(req, res, me) {
  const { canAccessDashboard } = await import('../lib/auth.mjs');
  if (!canAccessDashboard(me.role, 'organic_social')) return res.status(403).json({ error: 'Forbidden' });
  const { instagramCreds, instagramConfigured, instagramAccounts, fetchInstagramProfile, fetchInstagramInsights, fetchInstagramMedia, fetchInstagramMediaInsights, fetchInstagramBusinessDiscovery, exchangeForLongLivedToken, refreshLongLivedToken } = await import('../lib/instagram.mjs');
  const mode = (req.query && req.query.mode) || 'profile';
  // Lists every connected account (key only, no tokens) so the dashboard knows
  // how many cards to render before fetching any of them.
  if (mode === 'accounts') {
    return res.status(200).json({ accounts: instagramAccounts().map(a => ({ key: a.key })) });
  }
  const accountKey = req.query && req.query.account;
  const creds = accountKey
    ? (instagramAccounts().find(a => a.key === accountKey) || null)
    : instagramCreds();
  if (!creds || !instagramConfigured(creds)) return res.status(200).json({ configured: false });
  try {
    if (mode === 'profile') {
      const profile = await fetchInstagramProfile(creds);
      return res.status(200).json({ configured: true, profile });
    }
    if (mode === 'insights') {
      const metrics = (req.query && req.query.metrics) || 'reach,accounts_engaged,total_interactions,profile_views';
      const since = req.query && req.query.since;
      const until = req.query && req.query.until;
      const metricType = (req.query && req.query.metric_type) || 'time_series';
      const breakdown = (req.query && req.query.breakdown) || null;
      if (!since || !until) return res.status(400).json({ error: 'since and until (unix timestamps) are required' });
      const insights = await fetchInstagramInsights(creds, metrics, since, until, metricType, breakdown);
      return res.status(200).json({ configured: true, insights });
    }
    // Recent posts/reels, most-recent-first -- NOT date-filtered by Instagram
    // itself (its /media edge has no since/until), so the frontend filters by
    // each item's own timestamp against whichever period is on screen.
    if (mode === 'media') {
      const media = await fetchInstagramMedia(creds, Number((req.query && req.query.limit) || 100));
      return res.status(200).json({ configured: true, media });
    }
    // Per-post insights. metrics is a raw pass-through -- the valid set
    // genuinely differs by media_type (image/carousel vs video/reels), so the
    // frontend picks the right list per post rather than this guessing.
    if (mode === 'media_insights') {
      const mediaId = req.query && req.query.mediaId;
      const metrics = req.query && req.query.metrics;
      if (!mediaId || !metrics) return res.status(400).json({ error: 'mediaId and metrics are required' });
      const insights = await fetchInstagramMediaInsights(creds, mediaId, metrics);
      return res.status(200).json({ configured: true, insights });
    }
    // Public stats on another account (no token of theirs needed). Not yet
    // confirmed to work under this app's Instagram-Login connection -- a real
    // error here is expected evidence, not a bug, until tested.
    if (mode === 'business_discovery') {
      const username = req.query && req.query.username;
      if (!username) return res.status(400).json({ error: 'username is required' });
      const result = await fetchInstagramBusinessDiscovery(creds, username);
      return res.status(200).json({ configured: true, result });
    }
    if (mode === 'exchange_token') {
      const result = await exchangeForLongLivedToken(creds);
      return res.status(200).json({ configured: true, result });
    }
    if (mode === 'refresh_token') {
      const result = await refreshLongLivedToken(creds);
      return res.status(200).json({ configured: true, result });
    }
    return res.status(400).json({ error: 'unknown mode' });
  } catch (e) {
    return res.status(502).json({ error: 'instagram fetch failed', detail: String((e && e.message) || e) });
  }
}

// GA4 -- gated the same way as Instagram/YouTube above. Live as of 2026-09-01
// (see lib/ga4.mjs's header comment).
async function handleGA4(req, res, me) {
  const { canAccessDashboard } = await import('../lib/auth.mjs');
  // Marketing Review's website-traffic slide reads the same range endpoint, so its viewers may too.
  const mrRange = (req.query && req.query.mode) === 'range' && canAccessDashboard(me.role, 'marketing_review');
  if (!mrRange && !canAccessDashboard(me.role, 'organic_social')) return res.status(403).json({ error: 'Forbidden' });
  const { ga4Creds, ga4Configured, fetchGA4WebsiteUsers } = await import('../lib/ga4.mjs');
  const creds = ga4Creds();
  if (!ga4Configured(creds)) return res.status(200).json({ configured: false });
  const mode = (req.query && req.query.mode) || 'range';
  try {
    if (mode === 'range') {
      const since = req.query && req.query.since;
      const until = req.query && req.query.until;
      if (!since || !until) return res.status(400).json({ error: 'since and until (YYYY-MM-DD) are required' });
      const range = await fetchGA4WebsiteUsers(creds, since, until);
      return res.status(200).json({ configured: true, range });
    }
    return res.status(400).json({ error: 'unknown mode' });
  } catch (e) {
    return res.status(502).json({ error: 'ga4 fetch failed', detail: String((e && e.message) || e) });
  }
}

// Super Tracker -- reads a PRIVATE Google Sheet (real cross-vertical B2C/B2B/
// Fly Finance/Fly Homes business numbers) via the Sheets API + a service-
// account share, never the public gviz/tq CSV export every other Quantum sheet
// uses -- the owner explicitly declined to make this one public. Config (which
// spreadsheet to read) lives in app_preferences under 'super_tracker_sheet_id',
// so a future workbook swap needs zero code change, same convention as every
// other admin-editable sheet-URL override in this app.
async function handleSuperTracker(req, res, me) {
  const { canAccessDashboard, supabaseAdmin } = await import('../lib/auth.mjs');
  if (!canAccessDashboard(me.role, 'super_tracker')) return res.status(403).json({ error: 'Forbidden' });
  const { superTrackerConfigured, fetchSuperTracker } = await import('../lib/superTracker.mjs');
  if (!superTrackerConfigured()) return res.status(200).json({ configured: false });
  try {
    const idRow = await supabaseAdmin('app_preferences?select=value&key=eq.super_tracker_sheet_id');
    const idRows = idRow.ok ? await idRow.json() : [];
    const sheetId = (idRows[0] && idRows[0].value) || undefined; // undefined -> fetchSuperTracker's own default
    const data = await fetchSuperTracker(sheetId);
    return res.status(200).json({ configured: true, ...data });
  } catch (e) {
    return res.status(502).json({ error: 'super tracker fetch failed', detail: String((e && e.message) || e) });
  }
}

// ---- Leverage Careers: Meta ad lookup (name -> link + picture) ----
// The Careers data tracks at AD level (the "campaign" name in the Careerv2 query
// is the Meta ad name), so a Careers row can be matched to its Meta ad by exact
// name. This returns ONLY what is needed to open and show the ad: a link, a
// picture URL, status. No spend or any other Meta number is read or returned.
// Cached in memory for an hour so page loads do not each hit Meta.
let _careersMetaAdsCache = null
async function handleCareersMetaAds(req, res, me) {
  const { canAccessDashboard, supabaseAdmin } = await import('../lib/auth.mjs')
  if (!canAccessDashboard(me.role, 'leverage_careers')) return res.status(403).json({ error: 'Forbidden' })
  try {
    const force = req.query && req.query.refresh === '1'
    if (!force && _careersMetaAdsCache && Date.now() - _careersMetaAdsCache.at < 60 * 60 * 1000) {
      return res.status(200).json(_careersMetaAdsCache.body)
    }
    const tr = await supabaseAdmin('meta_tokens?select=token&order=created_at.desc&limit=1')
    const trows = tr.ok ? await tr.json() : []
    const token = trows && trows[0] && trows[0].token
    if (!token) return res.status(200).json({ ok: false, error: 'No Meta token is connected. Connect Meta Ads first.', ads: {} })
    const G = 'https://graph.facebook.com/v19.0/'
    const j = async url => { const r = await fetch(url); return r.json() }
    // The Careers ad accounts are found by name, so a new Careers account is picked up by itself.
    const accs = await j(G + 'me/adaccounts?fields=name,account_id&limit=100&access_token=' + encodeURIComponent(token))
    if (accs.error) return res.status(200).json({ ok: false, error: 'Meta: ' + String(accs.error.message || '').slice(0, 160), ads: {} })
    const careers = (accs.data || []).filter(a => /^leverage careers/i.test(a.name || ''))
    const fields = 'name,effective_status,created_time,creative{instagram_permalink_url,effective_object_story_id,object_story_id,thumbnail_url,image_url,object_type,object_story_spec{video_data{image_url},link_data{picture}}}'
    const archived = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ARCHIVED'] }]))
    const all = []
    for (const acc of careers) {
      for (const extra of ['', '&filtering=' + archived]) {
        let url = G + 'act_' + acc.account_id + '/ads?fields=' + encodeURIComponent(fields) + '&limit=200' + extra + '&access_token=' + encodeURIComponent(token)
        for (let page = 0; url && page < 40; page++) {
          const d = await j(url)
          if (d.error) break
          for (const a of (d.data || [])) all.push(a)
          url = d.paging && d.paging.next
        }
      }
    }
    // Same name on several Meta ads (an ad reused in other ad sets): prefer an ACTIVE one, then the newest.
    const rank = a => (a.effective_status === 'ACTIVE' ? 2 : 0) * 1e15 + (Date.parse(a.created_time) || 0)
    const byName = new Map()
    for (const a of all) { const cur = byName.get(a.name); if (!cur || rank(a) > rank(cur)) byName.set(a.name, a) }
    const ads = {}
    for (const [name, a] of byName) {
      const c = a.creative || {}
      const story = c.effective_object_story_id || c.object_story_id || null
      const parts = story ? String(story).split('_') : []
      const fb = parts.length === 2 ? 'https://www.facebook.com/' + parts[0] + '/posts/' + parts[1] : null
      const ig = c.instagram_permalink_url || null
      const spec = c.object_story_spec || {}
      ads[name] = {
        id: a.id,
        status: a.effective_status,
        link: ig || fb || 'https://www.facebook.com/ads/library/?id=' + a.id,
        platform: ig ? 'instagram' : fb ? 'facebook' : 'library',
        image: (spec.video_data && spec.video_data.image_url) || c.image_url || (spec.link_data && spec.link_data.picture) || c.thumbnail_url || null,
        video: c.object_type === 'VIDEO',
      }
    }
    const body = { ok: true, ads, accounts: careers.map(a => a.name), fetchedAt: Date.now() }
    _careersMetaAdsCache = { at: Date.now(), body }
    return res.status(200).json(body)
  } catch (e) {
    return res.status(200).json({ ok: false, error: String(e && e.message || e).slice(0, 160), ads: {} })
  }
}

// Overall (Sheet + BigQuery pages): look up the real Meta ad for a list of our
// campaign names (on Facebook rows the campaign_name IS the Meta ad name). Two steps,
// because the Client ad account alone holds ~18,000 ads:
//   1. a name -> ad id index across every ad account on the shared token, names only,
//      one paged chain per effective_status run in parallel (~9s), cached for an hour;
//   2. creative details (link + picture) only for the ids that were asked for, 50 per
//      call, cached per id for an hour.
// Names are matched with shared/metaAdMatch.mjs (exact, normalised, unique prefix).
// Only a link, a picture and a status come back; every number stays our own data.
let _cibVsPortalCache = null // { at, body } for mode=cib_vs_portal, 30 min
let _metaNameIndex = null // { at, byName: { name: { id, status, created } } }
const _metaCreativeCache = new Map() // id -> { at, meta }
const META_STATUSES = ['ACTIVE', 'PAUSED', 'ARCHIVED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'DISAPPROVED', 'WITH_ISSUES', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'PENDING_BILLING_INFO']
async function buildMetaNameIndex(token) {
  const G = 'https://graph.facebook.com/v19.0/'
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  // One Graph call, retried on an error (Meta rate-limits a burst of calls on one
  // ad account); returns null when it still fails, so the caller can count it.
  const j = async url => {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const d = await (await fetch(url)).json()
        if (!d.error) return d
      } catch {}
      await sleep(800 * (attempt + 1))
    }
    return null
  }
  const accs = await j(G + 'me/adaccounts?fields=name,account_id&limit=100&access_token=' + encodeURIComponent(token))
  if (!accs) throw new Error('Meta: could not list the ad accounts')
  const jobs = []
  for (const acc of (accs.data || [])) for (const st of META_STATUSES) jobs.push({ acc, st })
  const all = []
  let failed = 0
  // At most 6 chains at once: a 110-way burst got throttled and returned a third of the ads.
  const queue = jobs.slice()
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const { acc, st } = queue.shift()
      const filt = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: [st] }]))
      let url = G + 'act_' + acc.account_id + '/ads?fields=name,effective_status,created_time&limit=500&filtering=' + filt + '&access_token=' + encodeURIComponent(token)
      for (let page = 0; url && page < 80; page++) {
        const d = await j(url)
        if (!d) { failed += 1; break }
        for (const a of (d.data || [])) all.push(a)
        url = d.paging && d.paging.next
      }
    }
  }))
  // Same name on several ads (an ad reused in other ad sets): prefer ACTIVE, then the newest.
  const rank = a => (a.effective_status === 'ACTIVE' ? 2 : 0) * 1e15 + (Date.parse(a.created_time) || 0)
  const best = new Map()
  for (const a of all) { const cur = best.get(a.name); if (!cur || rank(a) > rank(cur)) best.set(a.name, a) }
  const byName = {}
  for (const [name, a] of best) byName[name] = { id: a.id, status: a.effective_status }
  return { at: Date.now(), byName, adCount: all.length, failed, accounts: (accs.data || []).length }
}
async function handleMetaAdCreatives(req, res, me) {
  const { canAccessDashboard, supabaseAdmin } = await import('../lib/auth.mjs')
  const allowed = ['overall', 'overall_bigquery', 'leverage_careers'].some(id => canAccessDashboard(me.role, id, me.email))
  if (!allowed) return res.status(403).json({ error: 'Forbidden' })
  try {
    let body = req.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
    const names = [...new Set(((body && body.names) || []).filter(n => typeof n === 'string' && n.trim()))].slice(0, 400)
    if (!names.length) return res.status(200).json({ ok: true, ads: {} })
    const tr = await supabaseAdmin('meta_tokens?select=token&order=created_at.desc&limit=1')
    const trows = tr.ok ? await tr.json() : []
    const token = trows && trows[0] && trows[0].token
    if (!token) return res.status(200).json({ ok: false, error: 'No Meta token is connected. Connect Meta Ads first.', ads: {} })
    const force = req.query && req.query.refresh === '1'
    // A complete index is kept for an hour; one where some Meta calls failed only for
    // two minutes, so a throttled build is retried soon instead of hiding ads for an hour.
    const ttl = _metaNameIndex && _metaNameIndex.failed ? 2 * 60 * 1000 : 60 * 60 * 1000
    if (force || !_metaNameIndex || Date.now() - _metaNameIndex.at > ttl) _metaNameIndex = await buildMetaNameIndex(token)
    const { makeAdResolver } = await import('../shared/metaAdMatch.mjs')
    const resolve = makeAdResolver(_metaNameIndex.byName)
    const hits = {}
    names.forEach(n => { const h = resolve(n); if (h) hits[n] = h })
    const now = Date.now()
    const need = [...new Set(Object.values(hits).map(h => h.id))].filter(id => { const c = _metaCreativeCache.get(id); return !c || now - c.at > 60 * 60 * 1000 })
    const fields = 'effective_status,creative{instagram_permalink_url,effective_object_story_id,object_story_id,thumbnail_url,image_url,object_type,object_story_spec{video_data{image_url},link_data{picture}}}'
    const chunks = []
    for (let i = 0; i < need.length; i += 50) chunks.push(need.slice(i, i + 50))
    const queue = chunks.slice()
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const ids = queue.shift()
        const r = await fetch('https://graph.facebook.com/v19.0/?ids=' + ids.join(',') + '&fields=' + encodeURIComponent(fields) + '&access_token=' + encodeURIComponent(token))
        const d = await r.json()
        if (d && d.error) continue
        for (const id of ids) {
          const a = d && d[id]
          if (!a) continue
          const c = a.creative || {}
          const story = c.effective_object_story_id || c.object_story_id || null
          const parts = story ? String(story).split('_') : []
          const fb = parts.length === 2 ? 'https://www.facebook.com/' + parts[0] + '/posts/' + parts[1] : null
          const ig = c.instagram_permalink_url || null
          const spec = c.object_story_spec || {}
          _metaCreativeCache.set(id, { at: Date.now(), meta: {
            id, status: a.effective_status,
            link: ig || fb || 'https://www.facebook.com/ads/library/?id=' + id,
            platform: ig ? 'instagram' : fb ? 'facebook' : 'library',
            image: (spec.video_data && spec.video_data.image_url) || c.image_url || (spec.link_data && spec.link_data.picture) || c.thumbnail_url || null,
            video: c.object_type === 'VIDEO',
          } })
        }
      }
    }))
    const ads = {}
    for (const [n, h] of Object.entries(hits)) {
      const c = _metaCreativeCache.get(h.id)
      // Picture lookup failed: still return a working link to the ad in the Ads Library.
      ads[n] = c ? c.meta : { id: h.id, status: h.status, link: 'https://www.facebook.com/ads/library/?id=' + h.id, platform: 'library', image: null, video: false }
    }
    return res.status(200).json({ ok: true, ads, indexedAds: _metaNameIndex.adCount, failedCalls: _metaNameIndex.failed, indexedAt: _metaNameIndex.at })
  } catch (e) {
    return res.status(200).json({ ok: false, error: String(e && e.message || e).slice(0, 160), ads: {} })
  }
}

// Read-only proxy for the dashboard cache tables (2026-12-12). The browser used
// to read these straight from Supabase with the public anon key, so anyone
// could read (and write) them; they are now service-key only and read here.
// The client still builds the same PostgREST query string (sent whole in `q`)
// so paging, filters and ordering are unchanged. Only GET, only these tables,
// no embedded selects, at most 5,000 rows a request, and only for a signed-in
// user who can open at least one page that uses that table.
const SB_CACHE_TABLES = {
  apps_feed: ['apps', 'overall', 'overall_bigquery'],
  leverage_careers_v2_daily: ['leverage_careers'],
  monthly_qls_daily: ['lq_ops', 'lq_ops_monthly', 'overall', 'overall_bigquery', 'home'],
  overall_bq_daily: ['overall', 'overall_bigquery', 'marketing_review', 'leverage_careers'],
  overall_bq_daily_agg: ['overall', 'overall_bigquery', 'marketing_review', 'leverage_careers'],
  overall_funnel_daily: ['marketing_performance', 'overall', 'overall_bigquery'],
}
const SB_CACHE_MAX = 5000
// A short-lived signed link to the gzipped Apps snapshot that .github/workflows/
// apps-sync.yml writes to Supabase Storage (private bucket quantum-cache) after each
// sync. The browser downloads it straight from Storage: one file of a few MB instead
// of ~16 database reads, and no Vercel 4.5 MB response limit. The page checks the
// file's synced_at against the table before trusting it.
async function handleAppsSnapshot(req, res, me, canAccessDashboard) {
  res.setHeader('Cache-Control', 'private, no-store')
  if (!SB_CACHE_TABLES.apps_feed.some(id => canAccessDashboard(me.role, id))) return res.status(403).json({ error: 'Forbidden' })
  const base = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  try {
    const r = await fetch(base + '/storage/v1/object/sign/quantum-cache/apps_feed.json.gz', {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresIn: 300 }),
      signal: AbortSignal.timeout(10000),
    })
    if (!r.ok) return res.status(404).json({ error: 'No snapshot (' + r.status + ')' })
    const j = await r.json()
    const path = j.signedURL || j.signedUrl
    if (!path) return res.status(404).json({ error: 'No snapshot' })
    return res.status(200).json({ url: base + '/storage/v1' + path })
  } catch (e) {
    return res.status(504).json({ error: 'Snapshot link timed out' })
  }
}

async function handleSbCache(req, res, me, canAccessDashboard) {
  res.setHeader('Cache-Control', 'private, no-store')
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })
  const table = String((req.query && req.query.t) || '')
  const pages = SB_CACHE_TABLES[table]
  if (!pages) return res.status(400).json({ error: 'Unknown table' })
  if (!pages.some(id => canAccessDashboard(me.role, id))) return res.status(403).json({ error: 'Forbidden' })
  let q = String((req.query && req.query.q) || '')
  const parsed = new URLSearchParams(q)
  const sel = parsed.get('select')
  if (sel && /[()]/.test(sel)) return res.status(400).json({ error: 'Embedded selects are not allowed' })
  const headers = {}
  const range = req.headers['x-sb-range']
  if (range) {
    const m = /^(\d+)-(\d+)$/.exec(String(range))
    if (!m || +m[2] < +m[1] || +m[2] - +m[1] + 1 > SB_CACHE_MAX) return res.status(400).json({ error: 'Bad range' })
    headers.Range = String(range)
  }
  const lim = parsed.get('limit')
  if (lim != null) {
    const n = parseInt(lim, 10)
    if (!(n >= 0)) return res.status(400).json({ error: 'Bad limit' })
    if (n > SB_CACHE_MAX) { parsed.set('limit', String(SB_CACHE_MAX)); q = parsed.toString() }
  } else if (!range) {
    q = q + (q ? '&' : '') + 'limit=' + SB_CACHE_MAX
  }
  const prefer = req.headers['x-sb-prefer']
  if (prefer) {
    if (!/^count=(exact|planned|estimated)$/.test(String(prefer))) return res.status(400).json({ error: 'Bad prefer' })
    headers.Prefer = String(prefer)
  }
  const { supabaseAdmin } = await import('../lib/auth.mjs')
  // A hung read must fail fast so the page's own retry can run, instead of
  // spinning until Vercel's function limit.
  let r, body
  try {
    r = await supabaseAdmin(table + '?' + q, { headers, signal: AbortSignal.timeout(25000) })
    body = await r.text()
  } catch (e) {
    return res.status(504).json({ error: 'Cache read timed out' })
  }
  const cr = r.headers.get('content-range')
  if (cr) res.setHeader('X-Content-Range', cr)
  res.setHeader('Content-Type', 'application/json')
  // PostgREST answers a Range read with 206; pass it on as 200 so no cache or
  // proxy in between treats the body as a partial file.
  return res.status(r.status === 206 ? 200 : r.status).send(body)
}

export default async function handler(req, res) {
  // The one endpoint on this route an external, unauthenticated-to-Quantum
  // script is meant to reach -- the Team Mapping "read-only API" connector.
  // Deliberately checked BEFORE getSessionUser: an automation with no human
  // logged in has no session cookie to send, and never will.
  if ((req.query && req.query.source) === 'leadsquared' && (req.query && req.query.mode) === 'team_export_pull') {
    const { limited, clientIp } = await import('../lib/rateLimit.mjs')
    if (await limited(res, 'team-export:' + clientIp(req), 600, 60)) return
    return handleTeamExportPull(req, res)
  }
  // Same reasoning as team_export_pull above: powers the public, no-login
  // "Coach NPS Pulse" static page -- see handleNpsDashboard's own comment.
  if ((req.query && req.query.source) === 'nps_dashboard') {
    const { limited, clientIp } = await import('../lib/rateLimit.mjs')
    if (await limited(res, 'nps:' + clientIp(req), 600, 120)) return
    return handleNpsDashboard(req, res)
  }
  // Same reasoning as team_export_pull above: the GitHub Actions cron that
  // refreshes the Leverage Careers BigQuery cache has no human session to send
  // a cookie for, so it authenticates with x-cron-secret instead and has to be
  // let through before the getSessionUser gate below would otherwise 401 it.
  if (
    (req.query && req.query.source) === 'bigquery' &&
    (req.query && req.query.mode) === 'careers_sync' &&
    process.env.CRON_SECRET &&
    req.headers['x-cron-secret'] === process.env.CRON_SECRET
  ) {
    return handleBigQuery(req, res, { role: 'admin', email: 'cron' })
  }
  // Same reasoning, for the once-daily Apps BigQuery sync.
  if (
    (req.query && req.query.source) === 'bigquery' &&
    (req.query && req.query.mode) === 'apps_sync' &&
    process.env.CRON_SECRET &&
    req.headers['x-cron-secret'] === process.env.CRON_SECRET
  ) {
    return handleBigQuery(req, res, { role: 'admin', email: 'cron' })
  }
  // Same reasoning, for the daily SR Revenue fill of the ops sheet's Team Mapping tab.
  if (
    (req.query && req.query.source) === 'bigquery' &&
    (req.query && req.query.mode) === 'sr_revenue_fill' &&
    process.env.CRON_SECRET &&
    req.headers['x-cron-secret'] === process.env.CRON_SECRET
  ) {
    return handleBigQuery(req, res, { role: 'admin', email: 'cron' })
  }
  // Same reasoning, for the Coach NPS (pre-sales) BigQuery mirror.
  if (
    (req.query && req.query.source) === 'bigquery' &&
    (req.query && req.query.mode) === 'call_nps_sync' &&
    process.env.CRON_SECRET &&
    req.headers['x-cron-secret'] === process.env.CRON_SECRET
  ) {
    return handleBigQuery(req, res, { role: 'admin', email: 'cron' })
  }
  // Same reasoning, for the Overall BigQuery cache sync -- triggered by
  // cron-job.org (3x/day, sharp) instead of GitHub Actions' own scheduler,
  // which was confirmed live to silently drop scheduled runs on this repo.
  if (
    (req.query && req.query.source) === 'bigquery' &&
    (req.query && req.query.mode) === 'overall_bq_sync' &&
    process.env.CRON_SECRET &&
    req.headers['x-cron-secret'] === process.env.CRON_SECRET
  ) {
    return handleBigQuery(req, res, { role: 'admin', email: 'cron' })
  }
  // NOTE: the Frapp coaches push used to also have a cron-secret bypass here,
  // for a GitHub Actions schedule that polled team_frapp_push every 15
  // minutes. Removed -- explicit instruction: "I want it real time, no
  // dependency on GitHub cron and etc... API is made for real time not for
  // scheduled job." The push now fires synchronously from
  // notifyTeamMappingConnectors (see its own comment) the instant a real
  // change lands on this page -- add/edit/delete/restore/bulk-finish -- so
  // there is no external scheduler left to authenticate here. The manual
  // "Push to Frapp" button on Connectors still goes through the normal
  // getSessionUser gate below, unchanged.
  //
  // What IS still let through, below: LeadSquared's own User Automation
  // calling team_frapp_push_auto. This is not our scheduler -- LeadSquared has
  // no event trigger for a User being created/deactivated/moved between Sales
  // Groups (confirmed against their own docs: only "Start of a Workday" /
  // "End of a Workday" clock triggers exist for User Automation), so a change
  // made directly in LeadSquared, with no corresponding save on this page, can
  // never be instant either way. Rather than build a poll of our own to catch
  // that gap, LeadSquared's own Automation calls this endpoint twice a day and
  // it runs the exact same frappPush() every other path already uses.
  // Deliberately its own secret (LEADSQUARED_WEBHOOK_SECRET), not
  // CRON_SECRET -- this is configured on LeadSquared's side, in a User
  // Automation's Webhook action's own "Custom Headers" field, not in any of
  // our own infrastructure, so it should be rotatable independently of every
  // GitHub Actions workflow that still uses CRON_SECRET.
  if (
    (req.query && req.query.source) === 'leadsquared' &&
    (req.query && req.query.mode) === 'team_frapp_push_auto' &&
    process.env.LEADSQUARED_WEBHOOK_SECRET &&
    req.headers['x-lq-webhook-secret'] === process.env.LEADSQUARED_WEBHOOK_SECRET
  ) {
    return handleLeadSquared(req, res, { role: 'admin', email: 'leadsquared-automation' })
  }
  // Same reasoning again, for the bulk Opportunity-update chain's own continuation
  // call -- it's the server calling itself to keep draining a large batch, and the
  // browser that started the original import may already be closed by the time this
  // fires. email:'system:opp-chain' (not 'cron') so a continued row's created_by in
  // History reads differently from the admin who actually kicked the batch off.
  if (
    (req.query && req.query.source) === 'leadsquared' &&
    (req.query && req.query.mode) === 'update_opportunity_bulk_async_submit' &&
    process.env.CRON_SECRET &&
    req.headers['x-cron-secret'] === process.env.CRON_SECRET
  ) {
    return handleLeadSquared(req, res, { role: 'admin', email: 'system:opp-chain' })
  }
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })

  if ((req.query && req.query.source) === 'sbcache') {
    // Generous: a full Overall or Apps load is well under 200 reads.
    const { limited } = await import('../lib/rateLimit.mjs')
    if (await limited(res, 'sbcache:' + me.email, 600, 3000)) return
    return handleSbCache(req, res, me, canAccessDashboard)
  }
  if ((req.query && req.query.source) === 'apps_snapshot') {
    const { limited } = await import('../lib/rateLimit.mjs')
    if (await limited(res, 'apps-snapshot:' + me.email, 600, 60)) return
    return handleAppsSnapshot(req, res, me, canAccessDashboard)
  }
  if ((req.query && req.query.source) === 'leadsquared') return handleLeadSquared(req, res, me)
  if ((req.query && req.query.source) === 'bigquery') return handleBigQuery(req, res, me)
  if ((req.query && req.query.source) === 'b2c') return handleB2C(req, res, me)
  if ((req.query && req.query.source) === 'youtube') return handleYoutube(req, res, me)
  if ((req.query && req.query.source) === 'instagram') return handleInstagram(req, res, me)
  if ((req.query && req.query.source) === 'ga4') return handleGA4(req, res, me)
  if ((req.query && req.query.source) === 'super_tracker') return handleSuperTracker(req, res, me)
  if ((req.query && req.query.source) === 'coach_nps') return handleCoachNps(req, res, me)
  if ((req.query && req.query.source) === 'careers_meta_ads') return handleCareersMetaAds(req, res, me)
  if ((req.query && req.query.source) === 'meta_ad_creatives') return handleMetaAdCreatives(req, res, me)

  if (!canAccessDashboard(me.role, 'meta_ads') && !canAccessDashboard(me.role, 'google_ads')) {
    return res.status(403).json({ error: 'Forbidden' })
  }
  try {
    const since = (req.query && req.query.since) || null; // 'YYYY-MM-DD'
    const until = (req.query && req.query.until) || null;
    const SHEET_URL = await getSheetUrl();
    const r = await fetch(SHEET_URL, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) return res.status(502).json({ error: 'sheet fetch failed', status: r.status });
    const text = await r.text();
    const lines = text.split(/\r?\n/).filter(l => l.length > 0);
    if (lines.length < 2) return res.status(200).json({ byName: {}, byDate: {}, humanQL: {}, aiQL: {}, humanQLByDate: {}, aiQLByDate: {}, total: 0, rows: 0, distinct: 0, since, until, ts: Date.now() });
    const header = splitCsvLine(lines[0]).map(h => h.trim().toLowerCase());
    const dateIdx = header.indexOf('lead_created_date');
    const nameIdx = header.indexOf('opp_first_campaign_name');
    const leadsIdx = header.indexOf('leads');
    const humanQlIdx = header.indexOf('fw_human_ql_count');
    const aiQlIdx = header.indexOf('fw_ai_ql_count');
    const byName = {};
    const byDate = {}; // { 'YYYY-MM-DD': totalLeadsThatDay } - lets callers roll up into month/day buckets client-side
    const humanQL = {}; // { <adName>: FW_Human_QL_Count } -- all-time, ad-level, see note above
    const aiQL = {};    // { <adName>: FW_AI_QL_Count } -- all-time, ad-level, see note above
    const humanQLByDate = {}; // { 'YYYY-MM-DD': totalHumanQLThatDay } -- account-wide, for callers with no per-ad breakdown (e.g. Day-on-Day/Month-on-Month)
    const aiQLByDate = {};
    let total = 0; let rows = 0;
    for (let i = 1; i < lines.length; i++) {
      const cols = splitCsvLine(lines[i]);
      const name = (cols[nameIdx] || '').trim();
      if (!name) continue; // skip unattributed (blank) rows
      const iso = toIso(cols[dateIdx]);
      if (since || until) {
        if (!iso) continue;
        if (since && iso < since) continue;
        if (until && iso > until) continue;
      }
      const n = parseInt((cols[leadsIdx] || '0').replace(/[^0-9-]/g, ''), 10) || 0;
      byName[name] = (byName[name] || 0) + n;
      if (iso) byDate[iso] = (byDate[iso] || 0) + n;
      total += n; rows++;
      if (humanQlIdx !== -1) {
        const hq = parseInt((cols[humanQlIdx] || '').replace(/[^0-9-]/g, ''), 10);
        if (!isNaN(hq)) {
          humanQL[name] = (humanQL[name] || 0) + hq;
          if (iso) humanQLByDate[iso] = (humanQLByDate[iso] || 0) + hq;
        }
      }
      if (aiQlIdx !== -1) {
        const aq = parseInt((cols[aiQlIdx] || '').replace(/[^0-9-]/g, ''), 10);
        if (!isNaN(aq)) {
          aiQL[name] = (aiQL[name] || 0) + aq;
          if (iso) aiQLByDate[iso] = (aiQLByDate[iso] || 0) + aq;
        }
      }
    }
    res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=1800');
    return res.status(200).json({ byName, byDate, humanQL, aiQL, humanQLByDate, aiQLByDate, total, rows, distinct: Object.keys(byName).length, since, until, ts: Date.now() });
  } catch (e) {
    return res.status(500).json({ error: String(e && e.message || e) });
  }
}
