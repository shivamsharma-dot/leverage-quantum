import { waitUntil } from '@vercel/functions'
import { SLACK_CHANNELS, DEFAULT_CHANNEL_ID, channelHandle, confirmPhrase, phraseMatches } from '../shared/slackChannels.mjs'
import { runAgentToolLoop, CONTRIBUTION_TOOL, OVERALL_TOTALS_TOOL, fetchOverallTotals } from './ask-ai.mjs'
import { buildWelcomeEmail } from '../lib/welcomeEmail.mjs'
import { HOME_REPORTS, menuBlocks, homeReportBlocks, publishHome, resolveQuantumUser, canRun, buildHomeReport } from '../lib/slackHome.mjs'
// Plain ESM, no React/DOM -- safe as a static import from this .mjs handler
// (unlike api/crm-leads.js below, which is bundled CommonJS and must only
// ever be reached via a dynamic import()).
import { B2C_FULL_TABLE_VERSIONS, B2C_CASHFLOW_TABLE_VERSIONS, B2C_DAILY_REPORT_VERSIONS } from '../src/lib/b2cReport.js'
import { parseDmUsers, dmLabel, approvalRoute, b2cImageTitle, sentDmIdsFromLogs, remainingDmUsers } from '../lib/b2cDailyDm.mjs'
import { newPnlDirectProblems } from '../lib/b2cNewPnlReport.mjs'
import { buildB2CServerContext } from '../lib/b2cServerContext.mjs'
import { readEbitdaView, ebitdaYesterday, parseEbitdaView, buildEbitdaReport, extractEbitdaViewSections, onlineOfflineParsed, onlineOfflineSections, materialiseMessages, EBITDA_MONTHS, combineParsed, combineSections, ebitdaMonthStart, readEbitdaTab, extractSeniorManagers, EBITDA_COMBINED_TAB, EBITDA_SHEET_ID, breakEvenNeed, VAS_BREAK_EVEN_MANAGERS, COMBINED_LABEL } from '../lib/ebitdaManagerReport.mjs'
import crypto from 'node:crypto'

export const maxDuration = 60
// Slack's Events API signature (verifySlackSignature below) is an HMAC over the
// EXACT raw request bytes -- by the time Vercel's default bodyParser hands over
// an already-parsed req.body object, those bytes are gone. bodyParser is off for
// this whole file so the handler can read them once, itself, up front; every
// existing dispatch below still gets a normal parsed req.body, just populated
// manually instead of by the platform (see the top of the default export).
export const config = { api: { bodyParser: false } }

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://tsyekthwthxszmsgqfej.supabase.co'
const SUPABASE_KEY         = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRzeWVrdGh3dGh4c3ptc2dxZmVqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk3NjkzMDIsImV4cCI6MjA5NTM0NTMwMn0.bdM9h5c3PDu9hgggjBdbA-eb7kfF-79c6txOnCUxRhY'
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || SUPABASE_KEY
const AD_ACCOUNT   = 'act_641914389215638'

// ── Brand constants ───────────────────────────────────────────────────────────
const NAVY  = '#1F3C84'
const BLUE  = '#1C9FD4'
const CYAN  = '#29B9C3'
const GREEN = '#4CAE6F'
const FONT  = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif"

// Logo mark bars (green/blue/navy, heights 9/14/17px) - canonical source is
// shared/brandLogo.mjs. Duplicated here as literals (not imported) because this
// is a Vercel serverless .js handler and a static top-level import of an .mjs
// file from here risks ERR_REQUIRE_ESM (see CLAUDE.md). Email uses table-cell
// divs instead of <svg> for client compatibility, but the heights/colors/order
// below MUST stay byte-identical to BRAND_LOGO_BARS in shared/brandLogo.mjs.

// ── Helpers ───────────────────────────────────────────────────────────────────

async function graphGet(path, token, params = {}) {
  const qs = new URLSearchParams({ access_token: token, ...params }).toString()
  const res = await fetch(`https://graph.facebook.com/v19.0/${path}?${qs}`)
  const d = await res.json()
  if (d.error) throw new Error(d.error.message)
  return d
}

function getAction(actions, type) {
  return parseInt(actions?.find(a => a.action_type === type)?.value || 0)
}

function fmtINR(n) {
  n = parseFloat(n) || 0
  if (n >= 1e7) return '₹' + (n / 1e7).toFixed(2) + ' Cr'
  if (n >= 1e5) return '₹' + (n / 1e5).toFixed(1) + 'L'
  if (n >= 1000) return '₹' + Math.round(n).toLocaleString('en-IN')
  return '₹' + Math.round(n)
}

function fmt(d) { return d.toISOString().slice(0, 10) }

function fmtPct(n) { return (parseFloat(n) || 0).toFixed(2) + '%' }

function delta(cur, prev, higherIsBetter = true) {
  if (!prev || prev === 0) return ''
  const pct = ((cur - prev) / prev) * 100
  const isGood = higherIsBetter ? pct >= 0 : pct <= 0
  const sign = pct >= 0 ? '+' : ''
  return `<span style="font-size:11px;font-weight:700;color:${isGood ? '#059669' : '#DC2626'};margin-left:4px">${sign}${pct.toFixed(1)}%</span>`
}

async function getStoredToken() {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/meta_tokens?select=token&order=created_at.desc&limit=1`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` }
    })
    return (await res.json())?.[0]?.token || null
  } catch { return null }
}

async function getRecipients(reportType) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/allowed_users?receive_reports=eq.true&select=email,report_types`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` }
    })
    const rows = (await res.json()) || []
    return rows.filter(r => {
      if (!reportType) return true
      const t = r.report_types
      if (t == null) return true
      if (Array.isArray(t)) return t.length === 0 || t.includes(reportType)
      return true
    }).map(r => r.email).filter(Boolean)
  } catch { return [] }
}

// Any caller-supplied recipient list is attacker-controllable, and the Ask AI
// email path (handleChatAnswerEmail) is reachable by ANY signed-in viewer -- not
// just an admin -- while sending caller-supplied HTML from the company's verified
// Resend domain. Unrestricted, that is an open relay wearing our From: address.
// An address is accepted only if it is on the company domain or already has a row
// in allowed_users; everything else is reported back as rejected rather than
// silently dropped, so the caller can see what happened.
const RECIPIENT_DOMAIN = 'leverageedu.com'
const MAX_RECIPIENTS = 25
const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[A-Za-z]{2,}$/

async function rosterEmails() {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/allowed_users?select=email`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` }
    })
    const rows = (await res.json()) || []
    return new Set(rows.map(r => String(r.email || '').trim().toLowerCase()).filter(Boolean))
  } catch { return new Set() }
}

async function vetRecipients(list) {
  const seen = []
  for (const x of (list || [])) {
    const a = String(x == null ? '' : x).trim().toLowerCase()
    if (a && seen.indexOf(a) === -1) seen.push(a)
  }
  const allowed = []
  const rejected = []
  let roster = null
  for (const a of seen) {
    if (!EMAIL_RE.test(a)) { rejected.push(a); continue }
    if (a.endsWith('@' + RECIPIENT_DOMAIN)) { allowed.push(a); continue }
    if (roster === null) roster = await rosterEmails()
    if (roster.has(a)) allowed.push(a)
    else rejected.push(a)
  }
  return { allowed: allowed.slice(0, MAX_RECIPIENTS), rejected }
}

function rejectedRecipientError(vetted) {
  return 'Recipients must be @' + RECIPIENT_DOMAIN + ' addresses or existing Quantum members. Refused: ' + vetted.rejected.join(', ')
}

// Every preference the report path reads, in one list. The per channel keys come
// from shared/slackChannels.mjs, so adding a channel there widens this query by
// itself and nobody has to remember to edit a comma separated string down here.
const PREF_KEYS = Array.from(new Set([
  'report_from_name', 'report_from_email', 'report_subjects', 'auto_reports_enabled',
  'slack_webhook_url', 'slack_webhook_url_test', 'slack_channel_main',
  'slack_channel_test', 'slack_test_channels', 'slack_auto_reports_enabled',
  // Missing here meant handleB2CDailyReport's resolveApprovalDestination() could
  // never see whatever the admin actually picked in Settings -- cfg.b2c_approve_destination
  // was always undefined regardless of what was saved, so the Approve button always
  // fell back to the default test channel (voxpath) even after picking b2c_core.
  'b2c_approve_destination',
  // The editable "Revenue vs Cash Flow" note -- Settings > Data > "B2C Report
  // Note". Read here so handleB2CDailyReport can pass it through as
  // ctx.revVsCashflowNote, matching what CeoB2CDashboard.jsx's own on-demand
  // Send-to-Slack path already does client-side.
  'b2c_rev_vs_cashflow_note',
  // B2C Daily Report delivery for the 3 PM schedule: 'review' (default -- review
  // copy in #dashboard-testing, Approve + CEO PIN) or 'direct' (post straight to
  // the approval destination when every check in lib/b2cDailyChecks.mjs passes;
  // any failure falls back to 'review').
  'b2c_daily_mode',
  // 30 Dec 2026: [{ id, name }] of Slack users who get the Daily Report (old format) by DM from
  // the bot instead of the approval channel. Empty / unset = the channel, as before.
  'b2c_daily_dm_users',
  'b2c_mtd_dm_users',
]
  .concat(SLACK_CHANNELS.map(function (c) { return c.pref }))
  .concat(SLACK_CHANNELS.map(function (c) { return c.altPref }))
  .concat(SLACK_CHANNELS.map(function (c) { return c.hookPref }))
  .filter(Boolean)))

async function getReportConfig() {
  const out = {}
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/app_preferences?select=key,value&key=in.(${PREF_KEYS.join(',')})`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` }
    })
    const rows = (await res.json()) || []
    for (const r of rows) out[r.key] = r.value
  } catch {}
  return out
}

// ── Slack (Incoming Webhook) ──────────────────────────────────────────────────
// Webhook URL is admin-editable in Settings > Reports (app_preferences.slack_webhook_url),
// falling back to the SLACK_WEBHOOK_URL env var -- same override pattern as report_from_email.
//
// A webhook is bound to a single channel, so there is no way to redirect a post at send
// time -- testing safely means a SECOND webhook pointing at a test channel. Callers pass
// slackTarget:'test' to use it; anything else uses the main one. Deliberately no silent
// fallback from test to main: if the test webhook is missing we error out rather than
// posting a test message into the team channel.
//
// Two delivery modes, bot preferred:
//
//   BOT (SLACK_BOT_TOKEN, e.g. the workspace's "PM Analyst" app with chat:write) posts via
//   chat.postMessage, so ONE credential reaches ANY channel -- the channel is just an
//   argument. That's why test-then-production needs no second credential here.
//
//   WEBHOOK is the fallback for installs with no bot token. A webhook is welded to one
//   channel, so it needs a separate URL per channel.
//
// The token lives ONLY in the Vercel env, never in app_preferences: that table has RLS
// disabled and is readable with the public anon key that ships in the client bundle, so
// anything stored there is effectively public. Channel NAMES are not secrets and are fine
// there. (The pre-existing slack_webhook_url rows have this same exposure -- a webhook URL
// is a posting credential. Worth migrating to env separately.)
// Destinations:
//   test:<id> -- one of possibly SEVERAL named sandbox channels (see getTestChannels
//                below). Bare 'test' means "the first configured one". Safe, one click.
//   <id>      -- any channel id listed in shared/slackChannels.mjs, e.g. 'internal'
//                (team-performance-marketing), 'ceo' (performance_mktg_core) or
//                'b2c_core' (b2c-leverage-core). Channels marked guarded there need
//                an admin, that channel's own confirmation phrase, and the CEO PIN,
//                all three checked on the server before a single Slack call is made.
// 'prod', 'main', '' and anything unrecognised still resolve to internal, which is
// exactly where they resolved before this existed -- the scheduler and the older
// callers behave identically.
// One entry per channel, built straight from the shared directory so the API and
// the Send to Slack panel can never disagree about which channels exist or which
// of them are locked. Add a channel in shared/slackChannels.mjs, never here.
const SLACK_TARGETS = {}
SLACK_CHANNELS.forEach(function (c) { SLACK_TARGETS[c.id] = c })

// Multiple named test channels, admin-managed in Settings > Reports as
// app_preferences.slack_test_channels: [{id, name, channel}, ...]. Falls back to the
// original single slack_channel_test/SLACK_CHANNEL_TEST slot (labelled plain "Test
// channel") when the list has never been configured, so an account that shipped before
// this existed keeps working with zero migration.
function getTestChannels(cfg) {
  let list = Array.isArray(cfg.slack_test_channels) ? cfg.slack_test_channels : []
  list = list.filter(c => c && c.id && c.channel)
  if (!list.length) {
    const legacy = cfg.slack_channel_test || process.env.SLACK_CHANNEL_TEST
    if (legacy) list = [{ id: 'legacy', name: 'Test channel', channel: legacy }]
  }
  return list
}

// target is either a bare channel id from shared/slackChannels.mjs, 'test',
// 'test:<id>' to pick a SPECIFIC configured test channel by id, or
// 'raw:<channelId>' -- a channel picked ad hoc from Send to Slack's own
// "Browse channels" list (backed by slack_channel_list -> conversations.list)
// rather than one of the fixed named destinations above. 'raw:' keeps the
// ORIGINAL casing for the id, unlike every other branch here -- a real Slack
// channel id (e.g. C0B52AJS0TU) is case-sensitive.
function normaliseTarget(target) {
  const raw = String(target || '')
  const t = raw.toLowerCase()
  if (t === 'test') return { family: 'test', id: null }
  const m = t.match(/^test:(.+)$/)
  if (m) return { family: 'test', id: m[1] }
  const rm = raw.match(/^raw:(.+)$/i)
  if (rm) return { family: 'raw', id: rm[1] }
  if (SLACK_TARGETS[t]) return { family: t, id: null }
  return { family: DEFAULT_CHANNEL_ID, id: null }
}

function resolveSlackTarget(cfg, target, opts) {
  const { family, id } = normaliseTarget(target)

  if (family === 'test') {
    const channels = getTestChannels(cfg)
    const entry = (id && channels.find(c => c.id === id)) || channels[0]
    if (!entry) return { mode: 'bot', key: 'test', isTest: true, label: 'test channel', missing: 'No Slack test channel is set -- add one in Settings > Reports.' }
    const botToken = process.env.SLACK_BOT_TOKEN
    if (botToken) return { mode: 'bot', key: 'test', id: entry.id, token: botToken, channel: entry.channel, label: entry.name, isTest: true }
    // No webhook fallback for a SPECIFIC non-default test channel: a webhook is welded
    // to one channel, so only the account's single configured test webhook (always
    // meant for the FIRST/default test channel) can ever work this way.
    const url = cfg.slack_webhook_url_test || process.env.SLACK_WEBHOOK_URL_TEST
    return {
      mode: 'webhook', key: 'test', id: entry.id, url, label: entry.name, isTest: true,
      missing: url ? undefined : `Slack ${entry.name} is not connected -- add SLACK_BOT_TOKEN plus a channel, or a webhook URL, in Settings > Reports.`,
    }
  }

  if (family === 'raw') {
    const botToken = process.env.SLACK_BOT_TOKEN
    if (!botToken) return { mode: 'bot', key: 'raw', isTest: false, missing: 'Browse Channel needs SLACK_BOT_TOKEN -- an Incoming Webhook cannot post to an ad-hoc channel.' }
    // A channel picked from Browse can never be one of the two CEO-guarded
    // rooms in disguise -- resolve each guarded destination's REAL channel
    // value the exact same way the guarded branch below does, and refuse if
    // the raw id matches, so nobody skips the PIN gate just by picking the
    // CEO channel out of the browse list instead of its own named chip.
    const guardedHit = SLACK_CHANNELS.find(function (c) {
      if (!c.guarded) return false
      const real = cfg[c.pref] || process.env[c.env] || (c.altPref ? (cfg[c.altPref] || process.env[c.altEnv]) : '') || c.fallback || ''
      const realId = String(real).replace(/^#/, '')
      return realId && (realId === id || realId === c.name)
    })
    if (guardedHit) {
      return { mode: 'bot', key: family, label: guardedHit.label, isTest: false, guarded: true, missing: '#' + guardedHit.name + ' is only reachable from its own chip, after the PIN check.' }
    }
    const rawLabel = '#' + ((opts && opts.rawLabel) || id)
    return { mode: 'bot', key: 'raw:' + id, token: botToken, channel: id, label: rawLabel, isTest: false, guarded: false }
  }

  const spec = SLACK_TARGETS[family]
  const label = spec.label
  // A guarded destination is unreachable unless the caller states, in so many
  // words, that it has already run the PIN gate. Ask AI, the table exports and
  // the scheduler all call this without that flag, so none of them can be talked
  // into reaching a locked channel.
  if (spec.guarded && !(opts && opts.allowGuarded)) {
    return { mode: 'bot', key: family, label, isTest: false, guarded: true, missing: '#' + spec.name + ' is only reachable from Send to Slack, after the PIN check.' }
  }
  const botToken = process.env.SLACK_BOT_TOKEN
  if (botToken) {
    const channel = cfg[spec.pref] || process.env[spec.env]
      || (spec.altPref ? (cfg[spec.altPref] || process.env[spec.altEnv]) : '')
      || spec.fallback || ''
    if (channel) return { mode: 'bot', key: family, token: botToken, channel, label, isTest: false, guarded: !!spec.guarded }
    return { mode: 'bot', key: family, label, isTest: false, guarded: !!spec.guarded, missing: `No Slack ${label} set -- add the channel in Settings > Reports.` }
  }
  // No webhook fallback for a locked channel on purpose: a webhook cannot upload
  // chart images this report is built around, so it could only ever post a
  // half-report to the one audience that must not receive one.
  if (spec.guarded) {
    return { mode: 'bot', key: family, label, isTest: false, guarded: true, missing: '#' + spec.name + ' needs SLACK_BOT_TOKEN -- an Incoming Webhook cannot post this report.' }
  }
  const url = cfg[spec.hookPref] || process.env[spec.hookEnv]
  return {
    mode: 'webhook', key: family, url, label, isTest: false,
    missing: `Slack ${label} is not connected -- add SLACK_BOT_TOKEN plus a channel, or a webhook URL, in Settings > Reports.`,
  }
}

// chat.postMessage answers 200 with {ok:false,error:...} rather than an HTTP error, so the
// body has to be inspected. The common failures are translated because "not_in_channel" on
// its own tells an admin nothing about what to actually do.
async function postToSlackBot(token, channel, payload) {
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ channel, ...payload }),
  })
  const data = await res.json().catch(() => ({}))
  if (data.ok) return data
  const hints = {
    not_in_channel: `the bot isn't in ${channel} yet -- run "/invite @pm_analyst" in that channel`,
    channel_not_found: `channel ${channel} not found -- check the name (with #) or use its channel ID`,
    is_archived: `channel ${channel} is archived`,
    invalid_auth: 'SLACK_BOT_TOKEN is invalid or revoked',
    not_authed: 'SLACK_BOT_TOKEN is missing',
    missing_scope: `the app is missing a required scope (needs chat:write); needed: ${data.needed || '?'}`,
  }
  throw new Error(`Slack: ${hints[data.error] || data.error || 'unknown error'}`)
}

async function deliverToSlack(hook, payload) {
  if (hook.mode === 'bot') return postToSlackBot(hook.token, hook.channel, payload)
  return postToSlack(hook.url, payload)
}

// Settings > Reports > Slack redesign (2026-08-27): the channel picker used
// to only ever show channels someone had already typed in by hand. This
// lists every real channel the bot token can see, via conversations.list.
// channels:read (already granted) covers public channels; a private one
// only appears if the app also has groups:read AND the bot has been
// invited to it -- both real, separate requirements, so a channel missing
// from this list isn't necessarily a bug, it's one of those two gates.
async function handleSlackChannelList(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) { await logSlackBlocked(null, 'channel list', 'Not signed in'); return res.status(401).json({ error: 'Not signed in' }) }
  // Open to every signed-in user (was admin-only until 2026-10-29, direct instruction:
  // anyone can send a report to any channel in the dropdown). Only channel names and ids
  // are returned, never a credential. The two CEO-guarded channels still need the phrase and
  // PIN: resolveSlackTarget refuses them for a Browse-picked channel, so this list cannot be
  // used to reach a locked room.

  const token = process.env.SLACK_BOT_TOKEN
  if (!token) { await logSlackBlocked(me, 'channel list', 'SLACK_BOT_TOKEN is not configured'); return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not configured' }) }

  const channels = []
  let cursor = ''
  try {
    do {
      const q = new URLSearchParams({
        types: 'public_channel,private_channel',
        exclude_archived: 'true',
        limit: '200',
        ...(cursor ? { cursor } : {}),
      })
      const r = await fetch('https://slack.com/api/conversations.list?' + q.toString(), {
        headers: { Authorization: `Bearer ${token}` },
      })
      const data = await r.json()
      if (!data.ok) {
        const hints = {
          invalid_auth: 'SLACK_BOT_TOKEN is invalid or revoked',
          not_authed: 'SLACK_BOT_TOKEN is missing',
          missing_scope: `the app is missing a scope conversations.list needs (channels:read, and groups:read for private channels)`,
        }
        const why = hints[data.error] || data.error || 'Slack conversations.list failed'
        await logSlackBlocked(me, 'channel list', why)
        return res.status(502).json({ error: why })
      }
      for (const c of data.channels || []) {
        channels.push({ id: c.id, name: c.name, isPrivate: !!c.is_private, isMember: !!c.is_member, numMembers: c.num_members || 0 })
      }
      cursor = data.response_metadata?.next_cursor || ''
    } while (cursor)
  } catch (e) {
    await logSlackBlocked(me, 'channel list', 'Slack request failed: ' + e.message)
    return res.status(502).json({ error: 'Slack request failed: ' + e.message })
  }

  channels.sort((a, b) => a.name.localeCompare(b.name))
  return res.status(200).json({ channels })
}

// Admin-only, READ-ONLY look at a channel's recent messages, as the Quantum bot
// itself (conversations.history). Never posts. Needs groups:history for a private
// channel (granted) and the bot to have been added to that channel.
async function handleSlackChannelHistory(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not configured' })
  const want = String(req.body?.channel || req.query?.channel || '').replace(/^#/, '').trim()
  if (!want) return res.status(400).json({ error: 'channel is required (name or id)' })
  const limit = Math.max(1, Math.min(100, parseInt(req.body?.limit || req.query?.limit || '30', 10) || 30))
  const call = async (method, params) => {
    const r = await fetch('https://slack.com/api/' + method + '?' + new URLSearchParams(params).toString(), { headers: { Authorization: `Bearer ${token}` } })
    return r.json()
  }
  try {
    let id = /^[CGD][A-Z0-9]{8,}$/.test(want) ? want : ''
    let name = want
    // 30 Dec 2026: a user id (U...) reads the bot's own DM with that person (im:history), so an
    // admin can see what the bot sent them; Slack shows nobody else a bot's DMs.
    if (!id && /^[UW][A-Z0-9]{8,}$/.test(want)) {
      const o = await (await fetch('https://slack.com/api/conversations.open', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ users: want }),
      })).json().catch(() => ({}))
      if (!o.ok || !o.channel || !o.channel.id) return res.status(502).json({ error: 'Could not open the bot DM: ' + (o.error || 'unknown') })
      id = o.channel.id
      name = 'DM with ' + want
    }
    if (!id) {
      let cursor = ''
      do {
        const d = await call('conversations.list', { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '200', ...(cursor ? { cursor } : {}) })
        if (!d.ok) return res.status(502).json({ error: d.error || 'conversations.list failed' })
        const hit = (d.channels || []).find(c => c.name === want)
        if (hit) { id = hit.id; name = hit.name; if (!hit.is_member) return res.status(200).json({ ok: false, channel: name, id, error: 'The bot is not a member of this channel -- add @Quantum to it first.' }) ; break }
        cursor = d.response_metadata?.next_cursor || ''
      } while (cursor)
      if (!id) return res.status(404).json({ error: 'The bot cannot see a channel named "' + want + '" (it is private and the bot was not added, or the name is different).' })
    }
    // Any timeline, no redeploy: `days` (look back N days, up to 400), or an explicit
    // `from` / `to` (YYYY-MM-DD, India time; `to` is inclusive). Paged, up to 2000 messages.
    const istDay = (d, endOfDay) => Math.floor(new Date(d + (endOfDay ? 'T23:59:59' : 'T00:00:00') + '+05:30').getTime() / 1000)
    const fromStr = String(req.body?.from || req.query?.from || '')
    const toStr = String(req.body?.to || req.query?.to || '')
    const days = Math.max(0, Math.min(400, parseInt(req.body?.days || req.query?.days || '0', 10) || 0))
    const h = { ok: true, messages: [] }
    let oldest = '', latest = ''
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromStr)) oldest = String(istDay(fromStr, false))
    else if (days > 0) oldest = String(Math.floor(Date.now() / 1000) - days * 86400)
    if (/^\d{4}-\d{2}-\d{2}$/.test(toStr)) latest = String(istDay(toStr, true))
    if (oldest || latest) {
      let cursor = ''
      do {
        const d = await call('conversations.history', { channel: id, limit: '200', ...(oldest ? { oldest } : {}), ...(latest ? { latest } : {}), ...(cursor ? { cursor } : {}) })
        if (!d.ok) return res.status(502).json({ error: d.error || 'conversations.history failed', channel: name, id })
        h.messages.push(...(d.messages || []))
        cursor = d.response_metadata?.next_cursor || ''
      } while (cursor && h.messages.length < 2000)
    } else {
      const d = await call('conversations.history', { channel: id, limit: String(limit) })
      if (!d.ok) return res.status(502).json({ error: d.error || 'conversations.history failed', channel: name, id })
      h.messages = d.messages || []
    }
    const names = {}
    const who = async (u) => {
      if (!u) return ''
      if (names[u] === undefined) { const d = await call('users.info', { user: u }); names[u] = d.ok ? (d.user?.real_name || d.user?.name || u) : u }
      return names[u]
    }
    const messages = []
    for (const m of h.messages || []) {
      messages.push({
        ts: m.ts,
        at: new Date(parseFloat(m.ts) * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        from: m.bot_id || m.subtype === 'bot_message' ? (m.username || m.bot_profile?.name || 'bot') : await who(m.user),
        isBot: !!(m.bot_id || m.subtype === 'bot_message'),
        text: String(m.text || '').slice(0, Math.max(40, Math.min(4000, parseInt(req.body?.chars || req.query?.chars || '1500', 10) || 1500))),
        replies: m.reply_count || 0,
        files: (m.files || []).map(f => f.name || f.title).filter(Boolean),
        table: (m.blocks || []).filter(b => b.type === 'table').map(b => (b.rows || []).map(r => r.map(c => c.text || (c.elements || []).map(e => (e.elements || []).map(x => x.text || '').join('')).join('')).join(' | '))),
        threadFiles: m.reply_count && (req.body?.withReplies || req.query?.withReplies)
          ? await call('conversations.replies', { channel: id, ts: m.ts, limit: '20' }).then(d => (d.messages || []).slice(1).flatMap(x => (x.files || []).map(f => f.name || f.title))).catch(() => [])
          : undefined,
      })
    }
    const fromUser = String(req.body?.fromUser || req.query?.fromUser || '').toLowerCase()
    const contains = String(req.body?.contains || req.query?.contains || '').toLowerCase()
    const out = messages.filter(m => (!fromUser || m.from.toLowerCase().includes(fromUser)) && (!contains || m.text.toLowerCase().includes(contains)))
    const byAuthor = {}
    out.forEach(m => { byAuthor[m.from] = (byAuthor[m.from] || 0) + 1 })
    return res.status(200).json({ ok: true, channel: name, id, total: messages.length, count: out.length, byAuthor, messages: out.reverse() })
  } catch (e) {
    return res.status(502).json({ error: 'Slack request failed: ' + e.message })
  }
}

// Admin-only, READ-ONLY inventory of the channels the Quantum bot is in: name, public or
// private, topic / purpose, member names, and when the last message was. Optional filters
// so any question needs no redeploy: `privateOnly` (default true), `memberLike` (only
// channels that have a member whose name contains this text, e.g. "akshay"), `members`
// (default true). Never posts.
async function handleSlackBotChannels(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not configured' })
  const b = req.body || {}
  const privateOnly = b.privateOnly === undefined ? true : !!b.privateOnly
  const withMembers = b.members === undefined ? true : !!b.members
  const memberLike = String(b.memberLike || '').toLowerCase().trim()
  const call = async (method, params) => {
    const r = await fetch('https://slack.com/api/' + method + '?' + new URLSearchParams(params).toString(), { headers: { Authorization: `Bearer ${token}` } })
    return r.json()
  }
  try {
    const chans = []
    let cursor = ''
    do {
      const d = await call('conversations.list', { types: privateOnly ? 'private_channel' : 'public_channel,private_channel', exclude_archived: 'true', limit: '200', ...(cursor ? { cursor } : {}) })
      if (!d.ok) return res.status(502).json({ error: d.error || 'conversations.list failed' })
      for (const c of d.channels || []) if (c.is_member) chans.push(c)
      cursor = d.response_metadata?.next_cursor || ''
    } while (cursor)

    const users = {}
    cursor = ''
    do {
      const d = await call('users.list', { limit: '500', ...(cursor ? { cursor } : {}) })
      if (!d.ok) break
      for (const u of d.members || []) users[u.id] = u.real_name || u.name || u.id
      cursor = d.response_metadata?.next_cursor || ''
    } while (cursor)

    const out = await Promise.all(chans.map(async c => {
      let members = []
      if (withMembers || memberLike) {
        let mc = ''
        do {
          const d = await call('conversations.members', { channel: c.id, limit: '500', ...(mc ? { cursor: mc } : {}) })
          if (!d.ok) break
          members.push(...(d.members || []).map(u => users[u] || u))
          mc = d.response_metadata?.next_cursor || ''
        } while (mc)
      }
      const h = await call('conversations.history', { channel: c.id, limit: '1' })
      const last = h.ok && h.messages && h.messages[0] ? h.messages[0] : null
      return {
        id: c.id, name: c.name, isPrivate: !!c.is_private, numMembers: c.num_members || members.length,
        topic: c.topic?.value || '', purpose: c.purpose?.value || '',
        lastAt: last ? new Date(parseFloat(last.ts) * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '',
        lastFrom: last ? (last.bot_id || last.subtype === 'bot_message' ? 'bot' : (users[last.user] || last.user)) : '',
        members: members.sort(),
      }
    }))
    const kept = memberLike ? out.filter(c => c.members.some(m => String(m).toLowerCase().includes(memberLike))) : out
    kept.sort((a, b) => a.name.localeCompare(b.name))
    return res.status(200).json({ ok: true, count: kept.length, channels: kept })
  } catch (e) {
    return res.status(502).json({ error: 'Slack request failed: ' + e.message })
  }
}

async function postToSlack(webhookUrl, payload) {
  const res = await fetch(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const text = await res.text()
  if (!res.ok || text.trim() !== 'ok') throw new Error(text || `Slack webhook error ${res.status}`)
  return text
}

// Slack has no native markdown-table rendering, so pipe tables are rendered as an aligned
// monospace code block instead; **bold** becomes Slack's *bold* mrkdwn syntax.
function mdToSlackText(md) {
  if (!md) return ''
  let text = String(md)
  const tableRe = /((?:^\|.*\|[ \t]*\r?\n)+)/gm
  text = text.replace(tableRe, block => {
    const lines = block.trim().split('\n').filter(l => !/^\|[\s:|-]+\|$/.test(l.trim()))
    const rows = lines.map(l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()))
    if (!rows.length) return block
    const widths = rows[0].map((_, ci) => Math.max(...rows.map(r => (r[ci] || '').length)))
    const rendered = rows.map(r => r.map((c, ci) => (c || '').padEnd(widths[ci])).join('  ')).join('\n')
    return '```\n' + rendered + '\n```\n'
  })
  text = text.replace(/\*\*(.+?)\*\*/g, '*$1*')
  return text.trim()
}

function buildSlackAnswerBlocks({ question, answerMarkdown, askedBy, channelLabel, isTest }) {
  const body = mdToSlackText(answerMarkdown).slice(0, 2900)
  return {
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '📊 Ask AI Answer', emoji: true } },
      ...(isTest
        ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: `:test_tube: *Test post* -- sent to ${channelLabel || 'a test channel'} to check formatting.` }] }]
        : []),
      { type: 'section', text: { type: 'mrkdwn', text: `*${(question || '').slice(0, 300)}*` } },
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: body || '_No content_' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `Shared by ${askedBy || 'a teammate'} · Leverage Quantum` }] },
    ],
  }
}

function buildSlackExportBlocks({ title, columns, rows, sourcePage, askedBy, channelLabel, isTest }) {
  const cols = columns && columns.length ? columns : (rows[0] ? Object.keys(rows[0]) : [])
  const capped = rows.slice(0, 20)
  const widths = cols.map(c => Math.max(c.length, ...(capped.length ? capped.map(r => String(r[c] ?? '').length) : [0])))
  const headerLine = cols.map((c, ci) => c.padEnd(widths[ci])).join('  ')
  const sepLine = widths.map(w => '-'.repeat(w)).join('  ')
  const bodyLines = capped.map(r => cols.map((c, ci) => String(r[c] ?? '').padEnd(widths[ci])).join('  ')).join('\n')
  const table = '```\n' + headerLine + '\n' + sepLine + '\n' + bodyLines + '\n```'
  const truncNote = rows.length > 20 ? `\n_Showing first 20 of ${rows.length} rows -- use Export > CSV/Sheets for the full data._` : ''
  return {
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: `📤 ${(title || 'Export').slice(0, 140)}`, emoji: true } },
      // a test post says so on its face, so it can't be mistaken for a real report if
      // someone forwards a screenshot out of the test channel
      ...(isTest
        ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: `:test_tube: *Test post* -- sent to ${channelLabel || 'a test channel'} to check formatting.` }] }]
        : []),
      { type: 'context', elements: [{ type: 'mrkdwn', text: `${sourcePage ? sourcePage + ' · ' : ''}${rows.length} row${rows.length === 1 ? '' : 's'} · shared by ${askedBy || 'a teammate'}` }] },
      { type: 'section', text: { type: 'mrkdwn', text: (table + truncNote).slice(0, 2900) } },
    ],
  }
}

// Settings' connection test. Deliberately its own card: reusing the Ask AI answer blocks
// headed the message "Ask AI Answer" for something that is not one, and its copy claimed a
// "webhook" was connected even when the post had gone through the bot.
function buildSlackTestBlocks({ askedBy, channelLabel, mode }) {
  const via = mode === 'bot' ? 'the @pm_analyst bot' : 'an incoming webhook'
  return {
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '🧪 Slack connection test', emoji: true } },
      { type: 'section', text: { type: 'mrkdwn', text: `If you can see this, *Leverage Quantum* can post to the *${channelLabel || 'channel'}* via ${via}.` } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `Triggered from Settings by ${askedBy || 'an admin'} · Leverage Quantum` }] },
    ],
  }
}

function buildSlackReportSummary({ typeLabel, periodLabel, summary, todayLabel }) {
  const { spend, leads, cpl, ctr, freq } = summary
  return {
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: `📊 Meta Ads ${typeLabel} Report`, emoji: true } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `${periodLabel} · Generated ${todayLabel}` }] },
      { type: 'section', fields: [
        { type: 'mrkdwn', text: `*Spend*\n${fmtINR(spend)}` },
        { type: 'mrkdwn', text: `*Leads*\n${leads.toLocaleString('en-IN')}` },
        { type: 'mrkdwn', text: `*CPL*\n${fmtINR(cpl)}` },
        { type: 'mrkdwn', text: `*CTR*\n${fmtPct(ctr)}` },
        { type: 'mrkdwn', text: `*Frequency*\n${freq.toFixed(2)}x` },
      ] },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'Full report with campaign breakdown + AI analysis sent by email.' }] },
    ],
  }
}

async function handleSlackAnswer(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (!canAccessDashboard(me.role, 'ask_ai')) return res.status(403).json({ error: 'Forbidden' })

  const cfg = await getReportConfig()
  const hook = resolveSlackTarget(cfg, req.body?.slackTarget)
  if (!hook.url && !hook.channel) return res.status(500).json({ error: hook.missing })

  const { question, answerMarkdown } = req.body || {}
  if (!answerMarkdown) return res.status(400).json({ error: 'No answer content to send' })

  try {
    await deliverToSlack(hook, buildSlackAnswerBlocks({ question, answerMarkdown, askedBy: me.email, channelLabel: hook.label, isTest: hook.isTest }))
    await logReport({ report_type: 'slack answer', recipients: ['slack'], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, success: true })
  } catch (e) {
    await logReport({ report_type: 'slack answer', recipients: ['slack'], status: 'failed', error: e.message, triggered_by: me.email })
    return res.status(500).json({ error: e.message })
  }
}

async function handleSlackExport(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })

  // dashboardId is sent by ExportButton.jsx (a real PAGE_LIST id, not the free-text
  // sourcePage/filename label) so a restricted viewer can't export from a page they
  // were never granted. Older/unrecognized callers with no dashboardId fall back to
  // admin-only rather than silently allowing.
  const { title, columns, rows, sourcePage, dashboardId, slackTarget } = req.body || {}
  if (!dashboardId ? me.role !== 'admin' : !canAccessDashboard(me.role, dashboardId)) {
    return res.status(403).json({ error: 'Forbidden' })
  }

  const cfg = await getReportConfig()
  const hook = resolveSlackTarget(cfg, slackTarget)
  if (!hook.url && !hook.channel) return res.status(500).json({ error: hook.missing })

  if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'No rows to send' })

  // the channel is recorded in the log so a test post is never mistaken for a real one
  const logType = hook.isTest ? 'slack export (test)' : 'slack export'
  try {
    await deliverToSlack(hook, buildSlackExportBlocks({ title, columns, rows, sourcePage, askedBy: me.email, channelLabel: hook.label, isTest: hook.isTest }))
    await logReport({ report_type: logType, recipients: ['slack:' + hook.label], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, success: true, channel: hook.label })
  } catch (e) {
    await logReport({ report_type: logType, recipients: ['slack:' + hook.label], status: 'failed', error: e.message, triggered_by: me.email })
    return res.status(500).json({ error: e.message })
  }
}

// ── Ask AI "email this answer" - standalone, deliberately NOT sharing buildReport()'s
// Meta-token/campaign-table logic (that's tightly coupled to the auto-generated report
// shape). This is a much simpler wrapper: brand header/footer + the answer's own HTML.
function buildChatAnswerEmail({ question, answerHtml, askedBy }) {
  const todayLabel = new Date().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' })
  const q = (question||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><meta name="color-scheme" content="light">
<title>Ask AI answer - ${todayLabel}</title></head>
<body style="margin:0;padding:0;background-color:#F4F6F9;font-family:${FONT};color:#0F172A;-webkit-font-smoothing:antialiased">
<div style="margin:0;padding:32px 12px;background-color:#F4F6F9">
<div style="max-width:600px;margin:0 auto">

  <table width="100%" cellpadding="0" cellspacing="0" style="border-radius:20px 20px 0 0;overflow:hidden">
    <tr>
      <td width="25%" style="background-color:${NAVY};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${BLUE};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${CYAN};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${GREEN};font-size:0;line-height:0;height:5px">&nbsp;</td>
    </tr>
  </table>

  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#ffffff;box-shadow:0 24px 60px -24px rgba(15,23,42,0.18);border-left:1px solid #EEF1F6;border-right:1px solid #EEF1F6">
    <tr><td style="padding:32px 36px 24px">

      <table cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;padding-right:12px">
          <table cellpadding="0" cellspacing="0" style="background-color:#ffffff;border:1px solid #EEF1F6;border-radius:10px;box-shadow:0 3px 10px rgba(15,23,42,0.10)">
            <tr><td style="padding:9px 11px">
              <table cellpadding="0" cellspacing="0"><tr>
                <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:9px;background-color:${GREEN};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
                <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:14px;background-color:${BLUE};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
                <td valign="bottom"><div style="width:4px;height:17px;background-color:${NAVY};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
              </tr></table>
            </td></tr>
          </table>
        </td>
        <td style="vertical-align:middle">
          <div style="font-size:16px;font-weight:800;color:${NAVY};letter-spacing:.02em;line-height:1.2">Leverage Quantum</div>
        </td>
      </tr></table>

      <div style="margin-top:22px">
        <span style="display:inline-block;padding:4px 11px;border-radius:20px;background-color:#EAF7EE;font-size:10px;font-weight:700;color:#2D8659;letter-spacing:.08em;text-transform:uppercase">Ask AI Answer</span>
      </div>
      <div style="font-size:22px;font-weight:800;color:#0F172A;letter-spacing:-.01em;line-height:1.35;margin:12px 0 6px">${q}</div>
      <div style="font-size:12.5px;color:#94A3B8">Shared by <span style="color:#64748B;font-weight:600">${askedBy||'a teammate'}</span> &middot; ${todayLabel}</div>

    </td></tr>

    <tr><td style="padding:0 36px">
      <div style="height:1px;background-color:#EEF1F6"></div>
    </td></tr>

    <tr><td style="padding:24px 36px 32px">${answerHtml}</td></tr>
  </table>

  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border-radius:0 0 20px 20px;border:1px solid #EEF1F6;border-top:none">
    <tr><td style="padding:16px 36px;text-align:center">
      <span style="font-size:10.5px;color:#94A3B8">Leverage Quantum Ask AI &middot; ${todayLabel} &middot; Do not reply</span>
    </td></tr>
  </table>

</div>
</div>
</body>
</html>`
}

async function handleChatAnswerEmail(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (!canAccessDashboard(me.role, 'ask_ai')) return res.status(403).json({ error: 'Forbidden' })

  const RESEND_KEY = process.env.RESEND_API_KEY
  if (!RESEND_KEY) return res.status(500).json({ error: 'RESEND_API_KEY not configured' })

  const { question, answerHtml } = req.body || {}
  const asked = Array.isArray(req.body?.recipients) ? req.body.recipients : []
  if (!answerHtml) return res.status(400).json({ error: 'No answer content to send' })
  if (!asked.length) return res.status(400).json({ error: 'No recipients specified' })
  const vetted = await vetRecipients(asked)
  if (!vetted.allowed.length) return res.status(400).json({ error: rejectedRecipientError(vetted), rejected: vetted.rejected })
  const recipients = vetted.allowed

  try {
    const cfg = await getReportConfig()
    const fromAddr = cfg.report_from_email
      ? `${cfg.report_from_name || 'Leverage Quantum'} <${cfg.report_from_email}>`
      : (process.env.REPORT_FROM_EMAIL || 'Leverage Quantum <quantum@platform.leverageedu.com>')
    const html = buildChatAnswerEmail({ question, answerHtml, askedBy: me.email })
    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RESEND_KEY}` },
      body: JSON.stringify({ from: fromAddr, to: recipients, subject: `Ask AI: ${(question||'').slice(0,80)}`, html }),
    })
    const sendData = await sendRes.json()
    if (!sendRes.ok) throw new Error(sendData.message || JSON.stringify(sendData))
    await logReport({ report_type: 'chat answer', recipients, status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, success: true, recipients, id: sendData.id })
  } catch (e) {
    await logReport({ report_type: 'chat answer', recipients, status: 'failed', error: e.message, triggered_by: me.email })
    return res.status(500).json({ error: e.message })
  }
}

// Admin-only, ad-hoc raw-HTML send -- for a fully self-designed document (its
// own masthead/footer, no shared report chrome) that doesn't fit any existing
// report template. Unlike handleChatAnswerEmail this never wraps the HTML in
// buildChatAnswerEmail's own template; the caller's HTML goes to Resend as-is.
async function handleCustomHtmlEmail(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })

  const RESEND_KEY = process.env.RESEND_API_KEY
  if (!RESEND_KEY) return res.status(500).json({ error: 'RESEND_API_KEY not configured' })

  const { html, subject, label } = req.body || {}
  const asked = Array.isArray(req.body?.recipients) ? req.body.recipients : []
  const askedCc = Array.isArray(req.body?.cc) ? req.body.cc : []
  if (!html || typeof html !== 'string') return res.status(400).json({ error: 'No HTML content to send' })
  if (html.length > 1_800_000) return res.status(400).json({ error: 'HTML too large to send' })
  if (!asked.length) return res.status(400).json({ error: 'No recipients specified' })
  const vetted = await vetRecipients(asked)
  if (!vetted.allowed.length) return res.status(400).json({ error: rejectedRecipientError(vetted), rejected: vetted.rejected })
  const recipients = vetted.allowed
  const vettedCc = askedCc.length ? await vetRecipients(askedCc) : { allowed: [], rejected: [] }
  const cc = vettedCc.allowed
  const reportType = label || 'custom html'

  try {
    const cfg = await getReportConfig()
    const fromAddr = cfg.report_from_email
      ? `${cfg.report_from_name || 'Leverage Quantum'} <${cfg.report_from_email}>`
      : (process.env.REPORT_FROM_EMAIL || 'Leverage Quantum <quantum@platform.leverageedu.com>')
    const payload = { from: fromAddr, to: recipients, subject: subject || 'Leverage Quantum', html }
    if (cc.length) payload.cc = cc
    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RESEND_KEY}` },
      body: JSON.stringify(payload),
    })
    const sendData = await sendRes.json()
    if (!sendRes.ok) throw new Error(sendData.message || JSON.stringify(sendData))
    await logReport({ report_type: reportType, recipients: [...recipients, ...cc], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, success: true, recipients, cc, id: sendData.id })
  } catch (e) {
    await logReport({ report_type: reportType, recipients, status: 'failed', error: e.message, triggered_by: me.email })
    return res.status(500).json({ error: e.message })
  }
}

async function logReport({ report_type, recipients, status, error = null, triggered_by = 'cron' }) {
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/report_logs`, {
      method: 'POST',
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ report_type, recipients, status, error, triggered_by, sent_at: new Date().toISOString() })
    })
  } catch {}
}

// A refused or failed Slack send used to leave no trace (a 403 returns before anything is written
// to report_logs), so "why can't X send" could not be answered. Every refusal on the Slack send path
// now writes one row: report_type 'slack blocked: <why>', status 'failed', the real reason in `error`,
// the caller in triggered_by. (Status 'failed' because that is a value report_logs already holds.)
async function logSlackBlocked(me, why, detail) {
  await logReport({
    report_type: 'slack blocked: ' + why,
    recipients: null,
    status: 'failed',
    error: String(detail || why).slice(0, 400),
    triggered_by: (me && me.email) || 'not signed in',
  })
}

// ── Unassigned Leads (Human + AI) daily ops alert ────────────────────────────
// Two BigQuery-backed Connected Sheets, registered as standard Data Sources
// (Settings > Data > Data Sources -> sheet_url_human_unassigned / sheet_url_ai_unassigned),
// same override pattern as every other sheet source in this app. Recipient is
// fixed (not the general opt-in report-recipients list) since this is a
// targeted operational alert, not a subscribable report. Shivam is always CC'd.
const UNASSIGNED_LEADS_RECIPIENTS = ['akash.saxena@leverageedu.com']
const UNASSIGNED_LEADS_CC = ['shivam.sharma@leverageedu.com']
const HUMAN_UNASSIGNED_DEFAULT_URL = 'https://docs.google.com/spreadsheets/d/1FsfBQAAKWwnDCLFRbvamFaJiqs2nq8Wltk5e8LGAhRo/gviz/tq?tqx=out:csv&sheet=human_unassigned'
const AI_UNASSIGNED_DEFAULT_URL = 'https://docs.google.com/spreadsheets/d/1FsfBQAAKWwnDCLFRbvamFaJiqs2nq8Wltk5e8LGAhRo/gviz/tq?tqx=out:csv&sheet=AI_unassigned'

function parseCsvText(text) {
  const rows = []; let i = 0, field = '', row = [], inq = false
  while (i < text.length) {
    const c = text[i]
    if (inq) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue } inq = false; i++; continue }
      field += c; i++; continue
    } else {
      if (c === '"') { inq = true; i++; continue }
      if (c === ',') { row.push(field); field = ''; i++; continue }
      if (c === '\r') { i++; continue }
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue }
      field += c; i++; continue
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row) }
  const h = rows[0] || []
  return rows.slice(1).filter(r => r.length > 1).map(r => Object.fromEntries(h.map((k, idx) => [k.toLowerCase().trim(), (r[idx] || '').trim()])))
}

async function fetchSheetOverride(prefKey) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/app_preferences?select=value&key=eq.${prefKey}`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` }
    })
    const rows = await r.json()
    return rows?.[0]?.value || null
  } catch { return null }
}

async function fetchUnassignedSheet(prefKey, defaultUrl) {
  const override = await fetchSheetOverride(prefKey)
  const url = override || defaultUrl
  const res = await fetch(url + (url.includes('?') ? '&' : '?') + '_=' + Date.now())
  const text = await res.text()
  return { url, text, rows: parseCsvText(text) }
}

function parseDateLoose(s) {
  if (!s) return null
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
  if (m) return new Date(+m[3], +m[1] - 1, +m[2])
  const d = new Date(s)
  return isNaN(d) ? null : d
}
function ageDays(d) { return d ? Math.floor((Date.now() - d.getTime()) / 86400000) : null }
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }

function buildUnassignedLeadsEmail({ humanRows, aiRows, humanUrl, aiUrl }) {
  const todayLabel = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  const human = humanRows.map(r => ({
    channel: 'Human', prospectId: r['prospect_id'] || '', date: parseDateLoose(r['ai_activity_date']),
    campaign: r['opp_first_campaign_name'] || '', country: r['country_interested'] || '', owner: r['opportunity_owner_email'] || '',
  })).filter(r => r.prospectId)
  const ai = aiRows.map(r => ({
    channel: 'AI', prospectId: r['prospect_id'] || '', date: parseDateLoose(r['ai_activity_date']),
    campaign: r['opp_first_campaign_name'] || '', country: r['country_preference'] || '', owner: r['opportunity_owner_email'] || '',
  })).filter(r => r.prospectId)
  const all = [...human, ...ai].sort((a, b) => (a.date?.getTime() || 0) - (b.date?.getTime() || 0))
  const oldest = all[0]
  const total = human.length + ai.length
  const oldestAge = ageDays(oldest?.date)

  const statCard = (label, value, color) => `<td width="33%" style="padding:0 6px">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border-radius:12px;border:1px solid #EEF1F6">
      <tr><td style="padding:14px 16px">
        <div style="font-size:9.5px;font-weight:700;color:#94A3B8;letter-spacing:.08em;text-transform:uppercase;margin-bottom:6px">${label}</div>
        <div style="font-size:24px;font-weight:800;color:${color}">${value}</div>
      </td></tr>
    </table>
  </td>`

  const csvLinkCard = (label, count, url, color) => `<td width="50%" style="padding:0 6px">
    <a href="${escHtml(url)}" style="display:block;text-decoration:none;background-color:#ffffff;border:1px solid #EEF1F6;border-radius:12px;padding:14px 16px">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        <td>
          <div style="font-size:12.5px;font-weight:700;color:#0F172A">${label}</div>
          <div style="font-size:11px;color:#94A3B8;margin-top:2px">${count} rows &middot; opens as CSV</div>
        </td>
        <td width="24" style="text-align:right;vertical-align:middle">
          <span style="display:inline-block;width:24px;height:24px;border-radius:7px;background-color:${color}1A;color:${color};font-size:13px;font-weight:800;line-height:24px;text-align:center">&#8595;</span>
        </td>
      </tr></table>
    </a>
  </td>`

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><meta name="color-scheme" content="light">
<title>Unassigned Leads - ${todayLabel}</title></head>
<body style="margin:0;padding:0;background-color:#F4F6F9;font-family:${FONT};color:#0F172A;-webkit-font-smoothing:antialiased">
<div style="margin:0;padding:32px 12px;background-color:#F4F6F9">
<div style="max-width:640px;margin:0 auto">

  <table width="100%" cellpadding="0" cellspacing="0" style="border-radius:20px 20px 0 0;overflow:hidden">
    <tr>
      <td width="25%" style="background-color:${NAVY};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${BLUE};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${CYAN};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${GREEN};font-size:0;line-height:0;height:5px">&nbsp;</td>
    </tr>
  </table>

  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#ffffff;box-shadow:0 24px 60px -24px rgba(15,23,42,0.18);border-left:1px solid #EEF1F6;border-right:1px solid #EEF1F6">
    <tr><td style="padding:32px 36px 24px">

      <table cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;padding-right:12px">
          <table cellpadding="0" cellspacing="0" style="background-color:#ffffff;border:1px solid #EEF1F6;border-radius:10px;box-shadow:0 3px 10px rgba(15,23,42,0.10)">
            <tr><td style="padding:9px 11px">
              <table cellpadding="0" cellspacing="0"><tr>
                <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:9px;background-color:${GREEN};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
                <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:14px;background-color:${BLUE};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
                <td valign="bottom"><div style="width:4px;height:17px;background-color:${NAVY};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
              </tr></table>
            </td></tr>
          </table>
        </td>
        <td style="vertical-align:middle">
          <div style="font-size:16px;font-weight:800;color:${NAVY};letter-spacing:.02em;line-height:1.2">Leverage Quantum</div>
        </td>
      </tr></table>

      <div style="margin-top:22px">
        <span style="display:inline-block;padding:4px 11px;border-radius:20px;background-color:#EEF1FB;font-size:10px;font-weight:700;color:${NAVY};letter-spacing:.08em;text-transform:uppercase">Daily Ops Alert</span>
      </div>
      <div style="font-size:22px;font-weight:800;color:#0F172A;letter-spacing:-.01em;line-height:1.35;margin:12px 0 10px">${total} leads still need a floor owner</div>
      <div style="font-size:13.5px;color:#374151;line-height:1.7">
        Hi Akash,<br/>
        There are currently <strong>${total} leads</strong> without a real floor owner in LeadSquared - <strong>${human.length}</strong> from the Human calling channel and <strong>${ai.length}</strong> from the AI channel. The oldest has been sitting unassigned for <strong>${oldestAge == null ? '-' : oldestAge + ' days'}</strong>. Please review and assign owners as soon as possible.
      </div>

    </td></tr>

    <tr><td style="padding:8px 36px 20px">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        ${statCard('Human Unassigned', human.length, BLUE)}
        ${statCard('AI Unassigned', ai.length, GREEN)}
        ${statCard('Oldest Unassigned', (oldestAge ?? '-') + 'd', NAVY)}
      </tr></table>
    </td></tr>

    <tr><td style="padding:0 36px">
      <div style="height:1px;background-color:#EEF1F6"></div>
    </td></tr>

    <tr><td style="padding:24px 36px 8px">
      <div style="font-size:13px;font-weight:800;color:#0F172A;margin-bottom:12px">Download the full lists</div>
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        ${csvLinkCard('Human Unassigned CSV', human.length, humanUrl, BLUE)}
        ${csvLinkCard('AI Unassigned CSV', ai.length, aiUrl, GREEN)}
      </tr></table>
    </td></tr>

    <tr><td style="padding:14px 36px 32px">
      <div style="padding:12px 16px;border-radius:10px;background-color:#F8FAFC;border-left:3px solid ${NAVY};font-size:12px;color:#475569;line-height:1.6">
        &#128206; <strong>human_unassigned.csv</strong> and <strong>ai_unassigned.csv</strong> are also attached directly to this email.
      </div>
    </td></tr>
  </table>

  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border-radius:0 0 20px 20px;border:1px solid #EEF1F6;border-top:none">
    <tr><td style="padding:16px 36px;text-align:center">
      <span style="font-size:10.5px;color:#94A3B8">Leverage Quantum &middot; QL Ops &middot; ${todayLabel} &middot; Do not reply</span>
    </td></tr>
  </table>

</div>
</div>
</body>
</html>`
  return { html, total, humanCount: human.length, aiCount: ai.length }
}

async function handleUnassignedLeadsReport(req, res) {
  const triggered_by = req.body?.triggered_by || req.query?.triggered_by || 'cron'

  if (triggered_by === 'cron') {
    const provided = req.headers['x-cron-secret']
    if (!process.env.CRON_SECRET || provided !== process.env.CRON_SECRET) {
      return res.status(401).json({ error: 'Not signed in' })
    }
  } else {
    const { getSessionUser } = await import('../lib/auth.mjs')
    const me = getSessionUser(req)
    if (!me) return res.status(401).json({ error: 'Not signed in' })
    if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  }

  const RESEND_KEY = process.env.RESEND_API_KEY
  if (!RESEND_KEY) return res.status(500).json({ error: 'RESEND_API_KEY not configured' })

  try {
    const [human, ai] = await Promise.all([
      fetchUnassignedSheet('sheet_url_human_unassigned', HUMAN_UNASSIGNED_DEFAULT_URL),
      fetchUnassignedSheet('sheet_url_ai_unassigned', AI_UNASSIGNED_DEFAULT_URL),
    ])
    const { html, total, humanCount, aiCount } = buildUnassignedLeadsEmail({ humanRows: human.rows, aiRows: ai.rows, humanUrl: human.url, aiUrl: ai.url })

    const cfg = await getReportConfig()
    const fromAddr = cfg.report_from_email
      ? `${cfg.report_from_name || 'Leverage Quantum'} <${cfg.report_from_email}>`
      : (process.env.REPORT_FROM_EMAIL || 'Leverage Quantum <quantum@platform.leverageedu.com>')
    const todayLabel = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })

    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RESEND_KEY}` },
      body: JSON.stringify({
        from: fromAddr,
        to: UNASSIGNED_LEADS_RECIPIENTS,
        cc: UNASSIGNED_LEADS_CC,
        subject: `Unassigned Leads: ${total} need a floor owner - ${todayLabel}`,
        html,
        attachments: [
          { filename: 'human_unassigned.csv', content: Buffer.from(human.text).toString('base64') },
          { filename: 'ai_unassigned.csv', content: Buffer.from(ai.text).toString('base64') },
        ],
      }),
    })
    const sendData = await sendRes.json()
    if (!sendRes.ok) throw new Error(sendData.message || JSON.stringify(sendData))

    await logReport({ report_type: 'unassigned leads', recipients: [...UNASSIGNED_LEADS_RECIPIENTS, ...UNASSIGNED_LEADS_CC], status: 'sent', triggered_by })
    return res.status(200).json({ ok: true, success: true, recipients: [...UNASSIGNED_LEADS_RECIPIENTS, ...UNASSIGNED_LEADS_CC], humanCount, aiCount, total, id: sendData.id })
  } catch (e) {
    await logReport({ report_type: 'unassigned leads', recipients: [...UNASSIGNED_LEADS_RECIPIENTS, ...UNASSIGNED_LEADS_CC], status: 'failed', error: e.message, triggered_by })
    return res.status(500).json({ error: e.message })
  }
}

// ── Meta fetcher ──────────────────────────────────────────────────────────────

async function fetchMeta(token, since, until) {
  const range = JSON.stringify({ since, until })
  const [accIns, campaigns] = await Promise.all([
    graphGet(`${AD_ACCOUNT}/insights`, token, {
      fields: 'spend,impressions,clicks,ctr,cpm,reach,frequency,actions',
      time_range: range, level: 'account'
    }),
    graphGet(`${AD_ACCOUNT}/campaigns`, token, {
      fields: 'name,status,insights{spend,impressions,clicks,ctr,reach,frequency,actions}',
      limit: 30,
      date_preset: 'last_30d',
      effective_status: '["ACTIVE","PAUSED"]',
    })
  ])
  const acc   = accIns.data?.[0] || {}
  const camps = (campaigns.data || [])
    .map(c => ({ ...c, ins: c.insights?.data?.[0] || {} }))
    .filter(c => parseFloat(c.ins.spend || 0) > 0)
    .sort((a, b) => parseFloat(b.ins.spend) - parseFloat(a.ins.spend))
  return { acc, camps }
}

// ── AI analysis (token-efficient) ────────────────────────────────────────────

async function getAIAnalysis(summary, camps, reportType) {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) return '<p style="color:#94A3B8;font-size:13px">AI analysis unavailable - API key not configured.</p>'

  // Compact camp data - top 10 only, minimal fields
  const campText = camps.slice(0, 10).map(c => {
    const s   = parseFloat(c.ins.spend || 0)
    const ctr = parseFloat(c.ins.ctr || 0)
    const fr  = parseFloat(c.ins.frequency || 1)
    const l   = getAction(c.ins.actions, 'onsite_conversion.lead_grouped') || getAction(c.ins.actions, 'lead')
    const eps = l > 0 ? (l / (reportType === 'daily' ? 1 : reportType === 'weekly' ? 7 : 30)).toFixed(1) : '0'
    return `${c.name.slice(0,45)} | Spend:${fmtINR(s)} | CTR:${ctr.toFixed(2)}% | Freq:${fr.toFixed(1)}x | Leads:${l} | EPS:${eps}`
  }).join('\n')

  const typeLabel = reportType === 'daily' ? 'Yesterday' : reportType === 'weekly' ? 'Last 7 Days' : 'Last 30 Days'
  const prompt = `You are a senior Meta Ads analyst for Leverage Edu (Indian edtech, study abroad). Be sharp, specific, data-driven. No fluff.

PERIOD: ${typeLabel}
Spend: ${fmtINR(summary.spend)} | Leads: ${summary.leads} | CPL: ${fmtINR(summary.cpl)} | CTR: ${fmtPct(summary.ctr)} | Freq: ${summary.freq.toFixed(2)}x | Campaigns: ${camps.length}

TOP CAMPAIGNS (spend, CTR, freq, leads, EPS=leads/day):
${campText}

Write exactly 3 HTML sections using ONLY these inline styles:
- Alert box (red): <div style="padding:10px 14px;border-radius:8px;background:#FFF5F5;border-left:3px solid #EF4444;color:#7F1D1D;margin-bottom:8px;font-size:13px;line-height:1.6">
- Win box (green): <div style="padding:10px 14px;border-radius:8px;background:#F0FDF4;border-left:3px solid #22C55E;color:#14532D;margin-bottom:8px;font-size:13px;line-height:1.6">
- Note box (blue): <div style="padding:10px 14px;border-radius:8px;background:#EFF6FF;border-left:3px solid #3B82F6;color:#1E3A8A;margin-bottom:8px;font-size:13px;line-height:1.6">
- Section title: <div style="font-size:9px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#94A3B8;margin:16px 0 8px;padding-bottom:6px;border-bottom:1px solid #F1F5F9">TITLE</div>
- Highlight: <strong style="background:#FEF9C3;padding:1px 3px;border-radius:3px">VALUE</strong>

SECTION 1 - KEY SIGNALS (2-3 boxes: biggest win, biggest risk, one anomaly. Each box = 1 sentence with a real ₹ or % figure)
SECTION 2 - CAMPAIGN FLAGS (flag only campaigns with freq >3.5 OR EPS <20 OR CTR <0.5%. One line each. Name the campaign.)
SECTION 3 - TOP 3 ACTIONS (numbered divs. Specific. Each must name a campaign or metric. What to do THIS WEEK.)

Output only HTML. No preamble. No code fences. Max 600 words.`

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 2000, messages: [{ role: 'user', content: prompt }] })
    })
    const d = await res.json()
    if (!res.ok) throw new Error(d.error?.message || 'API error')
    return d.content?.[0]?.text || ''
  } catch(e) {
    return `<p style="color:#DC2626;font-size:13px">AI analysis error: ${e.message}</p>`
  }
}

// ── HTML email builder ────────────────────────────────────────────────────────

function kpiCard(label, value, sub, accent) {
  return `
    <td width="20%" style="padding:4px">
      <div style="background:#F8FAFC;border-radius:10px;border:0.5px solid #E2E8F0;border-top:3px solid ${accent};padding:12px 14px">
        <div style="font-size:20px;font-weight:800;color:#0F172A;letter-spacing:-0.03em;line-height:1">${value}</div>
        <div style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#94A3B8;margin-top:5px">${label}</div>
        ${sub ? `<div style="font-size:10.5px;color:#94A3B8;margin-top:3px">${sub}</div>` : ''}
      </div>
    </td>`
}

function campTable(camps, avgCTR) {
  if (!camps.length) return '<p style="color:#94A3B8;font-size:13px;padding:12px 0">No campaigns with spend in this period.</p>'
  const rows = camps.slice(0, 12).map((c, i) => {
    const s   = parseFloat(c.ins.spend || 0)
    const clk = parseInt(c.ins.clicks || 0)
    const ctr = parseFloat(c.ins.ctr || 0)
    const fr  = parseFloat(c.ins.frequency || 1)
    const l   = getAction(c.ins.actions, 'onsite_conversion.lead_grouped') || getAction(c.ins.actions, 'lead')
    const cpl = l > 0 ? s / l : 0
    const fatigue = fr > 3.5 || ctr < avgCTR * 0.5
    const rowBg = i % 2 === 0 ? '#fff' : '#FAFBFC'
    return `<tr style="background:${fatigue ? '#FFFBF0' : rowBg}">
      <td style="padding:9px 12px;font-size:12px;font-weight:600;color:#0F172A;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${c.name}">${c.name.length > 40 ? c.name.slice(0,38)+'…' : c.name}</td>
      <td style="padding:9px 8px;text-align:center"><span style="display:inline-block;padding:2px 7px;border-radius:12px;font-size:10px;font-weight:700;background:${c.status === 'ACTIVE' ? '#DCFCE7' : '#F1F5F9'};color:${c.status === 'ACTIVE' ? '#166534' : '#94A3B8'}">${c.status}</span></td>
      <td style="padding:9px 8px;font-size:12px;font-weight:700;color:#0F172A;text-align:right">${fmtINR(s)}</td>
      <td style="padding:9px 8px;font-size:12px;text-align:right;font-weight:600;color:${ctr >= 1 ? '#166534' : ctr >= avgCTR ? '#1E3A8A' : '#991B1B'}">${ctr.toFixed(2)}%</td>
      <td style="padding:9px 8px;font-size:12px;text-align:right;font-weight:600;color:${fr > 3.5 ? '#C2410C' : '#475569'}">${fr.toFixed(1)}x${fr > 3.5 ? ' ⚠' : ''}</td>
      <td style="padding:9px 8px;font-size:12px;font-weight:700;text-align:right;color:#0F172A">${l.toLocaleString('en-IN')}</td>
      <td style="padding:9px 8px;font-size:12px;text-align:right;color:#475569">${cpl > 0 ? fmtINR(cpl) : '-'}</td>
    </tr>`
  }).join('')

  return `
    <div style="overflow-x:auto;margin-top:4px">
      <table style="width:100%;border-collapse:collapse;font-family:${FONT}">
        <thead>
          <tr style="background:#F8FAFC;border-bottom:2px solid #E2E8F0">
            ${['Campaign','Status','Spend','CTR','Freq','Leads','CPL'].map(h =>
              `<th style="padding:9px ${h==='Campaign'?'12px':'8px'};font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#64748B;text-align:${h==='Campaign'?'left':'right'};white-space:nowrap">${h}</th>`
            ).join('')}
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${camps.length > 12 ? `<p style="font-size:11px;color:#94A3B8;margin:8px 0 0;text-align:center">Top 12 of ${camps.length} campaigns by spend</p>` : ''}`
}

function sectionTitle(emoji, title) {
  return `<div style="font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:#94A3B8;padding:16px 0 10px;border-bottom:1px solid #F1F5F9;margin-bottom:14px">${emoji}&nbsp; ${title}</div>`
}

// ── Main report builder ───────────────────────────────────────────────────────

async function buildReport(token, reportType) {
  const now   = new Date()
  const today = fmt(now)

  let since, until, periodLabel
  if (reportType === 'daily') {
    const yest = new Date(now); yest.setDate(yest.getDate() - 1)
    since = fmt(yest); until = fmt(yest)
    periodLabel = 'Yesterday - ' + yest.toLocaleDateString('en-IN', { weekday:'short', day:'2-digit', month:'short', year:'numeric' })
  } else if (reportType === 'weekly') {
    const end = new Date(now); end.setDate(end.getDate() - 1)
    const start = new Date(end); start.setDate(end.getDate() - 6)
    since = fmt(start); until = fmt(end)
    periodLabel = `Last 7 Days - ${start.toLocaleDateString('en-IN',{day:'2-digit',month:'short'})} to ${end.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'})}`
  } else {
    const start = new Date(now); start.setDate(start.getDate() - 30)
    since = fmt(start); until = today
    periodLabel = `Last 30 Days - ${start.toLocaleDateString('en-IN',{day:'2-digit',month:'short'})} to ${new Date(today).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'})}`
  }

  const { acc, camps } = await fetchMeta(token, since, until)

  const spend  = parseFloat(acc.spend || 0)
  const impr   = parseInt(acc.impressions || 0)
  const clicks = parseInt(acc.clicks || 0)
  const ctr    = parseFloat(acc.ctr || 0)
  const cpm    = parseFloat(acc.cpm || 0)
  const freq   = parseFloat(acc.frequency || 0)
  const reach  = parseInt(acc.reach || 0)
  const leads  = getAction(acc.actions, 'onsite_conversion.lead_grouped') || getAction(acc.actions, 'lead')
  const cpl    = leads > 0 ? spend / leads : 0
  const days   = reportType === 'daily' ? 1 : reportType === 'weekly' ? 7 : 30
  const eps    = leads > 0 ? (leads / days).toFixed(1) : '0'

  const summary = { spend, impr, clicks, ctr, cpm, freq, reach, leads, cpl, eps }
  const aiHTML  = await getAIAnalysis(summary, camps, reportType)

  const todayLabel = now.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' })
  const typeLabel  = reportType === 'daily' ? 'Daily' : reportType === 'weekly' ? 'Weekly' : 'Monthly'
  const accentColor = reportType === 'daily' ? BLUE : reportType === 'weekly' ? GREEN : NAVY
  const accentTint  = reportType === 'daily' ? '#EAF3FC' : reportType === 'weekly' ? '#EAF7EE' : '#EEF1FB'

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<meta name="color-scheme" content="light">
<title>Leverage Quantum - ${typeLabel} Report · ${todayLabel}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F6F9;font-family:${FONT};color:#0F172A;-webkit-font-smoothing:antialiased">
<div style="margin:0;padding:32px 12px;background-color:#F4F6F9">
<div style="max-width:680px;margin:0 auto">

  <!-- TOP ACCENT STRIPE -->
  <table width="100%" cellpadding="0" cellspacing="0" style="border-radius:20px 20px 0 0;overflow:hidden">
    <tr>
      <td width="25%" style="background-color:${NAVY};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${BLUE};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${CYAN};font-size:0;line-height:0;height:5px">&nbsp;</td>
      <td width="25%" style="background-color:${GREEN};font-size:0;line-height:0;height:5px">&nbsp;</td>
    </tr>
  </table>

  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#ffffff;box-shadow:0 24px 60px -24px rgba(15,23,42,0.18);border-left:1px solid #EEF1F6;border-right:1px solid #EEF1F6">

    <!-- HEADER -->
    <tr><td style="padding:32px 36px 24px">
      <table cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;padding-right:12px">
          <table cellpadding="0" cellspacing="0" style="background-color:#ffffff;border:1px solid #EEF1F6;border-radius:10px;box-shadow:0 3px 10px rgba(15,23,42,0.10)">
            <tr><td style="padding:9px 11px">
              <table cellpadding="0" cellspacing="0"><tr>
                <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:9px;background-color:${GREEN};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
                <td valign="bottom" style="padding-right:2px"><div style="width:4px;height:14px;background-color:${BLUE};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
                <td valign="bottom"><div style="width:4px;height:17px;background-color:${NAVY};border-radius:1.5px;font-size:0;line-height:0">&nbsp;</div></td>
              </tr></table>
            </td></tr>
          </table>
        </td>
        <td style="vertical-align:middle">
          <div style="font-size:16px;font-weight:800;color:${NAVY};letter-spacing:.02em;line-height:1.2">Leverage Quantum</div>
        </td>
      </tr></table>

      <div style="margin-top:22px">
        <span style="display:inline-block;padding:4px 11px;border-radius:20px;background-color:${accentTint};font-size:10px;font-weight:700;color:${accentColor};letter-spacing:.08em;text-transform:uppercase">${typeLabel} Report</span>
      </div>
      <div style="font-size:22px;font-weight:800;color:#0F172A;letter-spacing:-.01em;line-height:1.35;margin:12px 0 6px">Meta Ads Performance</div>
      <div style="font-size:12.5px;color:#94A3B8">${periodLabel} &middot; <span style="color:#64748B;font-weight:600">${AD_ACCOUNT}</span> &middot; Generated ${todayLabel}</div>
    </td></tr>

    <tr><td style="padding:0 36px">
      <div style="height:1px;background-color:#EEF1F6"></div>
    </td></tr>

    <!-- KPI STRIP -->
    <tr><td style="padding:24px 26px 4px">
      <table cellpadding="0" cellspacing="0" width="100%" style="table-layout:fixed">
        <tr>
          ${kpiCard('Spend', fmtINR(spend), `${camps.length} campaigns`, accentColor)}
          ${kpiCard('Leads', leads.toLocaleString('en-IN'), `EPS: ${eps}/day`, BLUE)}
          ${kpiCard('CPL', fmtINR(cpl), cpl > 3000 ? '⚠ Above target' : '✓ On track', cpl > 3000 ? '#EF4444' : '#22C55E')}
          ${kpiCard('CTR', fmtPct(ctr), ctr >= 1 ? '✓ Healthy' : '⚠ Below 1%', ctr >= 1 ? '#22C55E' : '#F59E0B')}
          ${kpiCard('Freq', freq.toFixed(2) + 'x', freq > 3.5 ? '⚠ Fatigue risk' : '✓ OK', freq > 3.5 ? '#EF4444' : '#22C55E')}
        </tr>
      </table>
    </td></tr>
    <tr><td style="padding:4px 36px 8px">
      <table cellpadding="0" cellspacing="0">
        <tr>
          <td style="padding-right:20px">
            <span style="font-size:11.5px;color:#64748B">Impressions</span>
            <span style="font-size:12px;font-weight:700;color:#0F172A;margin-left:6px">${impr.toLocaleString('en-IN')}</span>
          </td>
          <td style="padding-right:20px">
            <span style="font-size:11.5px;color:#64748B">Reach</span>
            <span style="font-size:12px;font-weight:700;color:#0F172A;margin-left:6px">${reach.toLocaleString('en-IN')}</span>
          </td>
          <td style="padding-right:20px">
            <span style="font-size:11.5px;color:#64748B">CPM</span>
            <span style="font-size:12px;font-weight:700;color:#0F172A;margin-left:6px">${fmtINR(cpm)}</span>
          </td>
          <td>
            <span style="font-size:11.5px;color:#64748B">Clicks</span>
            <span style="font-size:12px;font-weight:700;color:#0F172A;margin-left:6px">${clicks.toLocaleString('en-IN')}</span>
          </td>
        </tr>
      </table>
    </td></tr>

    <tr><td style="padding:0 36px">
      <div style="height:1px;background-color:#EEF1F6;margin-top:12px"></div>
    </td></tr>

    <!-- CAMPAIGN TABLE -->
    <tr><td style="padding:20px 26px 8px">
      ${sectionTitle('📊', 'Campaign Breakdown')}
      ${campTable(camps, ctr)}
    </td></tr>

    <tr><td style="padding:0 36px">
      <div style="height:1px;background-color:#EEF1F6"></div>
    </td></tr>

    <!-- AI ANALYSIS -->
    <tr><td style="padding:20px 26px 32px">
      ${sectionTitle('🤖', 'AI Analysis - Claude Sonnet')}
      ${aiHTML}
    </td></tr>

  </table>

  <!-- FOOTER -->
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border-radius:0 0 20px 20px;border:1px solid #EEF1F6;border-top:none">
    <tr><td style="padding:16px 36px;text-align:center">
      <span style="font-size:10.5px;color:#94A3B8">Leverage Quantum &middot; Auto-generated &middot; ${todayLabel} &middot; Do not reply</span>
    </td></tr>
  </table>

</div>
</div>
</body>
</html>`

  return { html, summary, periodLabel, typeLabel }
}

// ── Handler ───────────────────────────────────────────────────────────────────

// ── Slack: post a dashboard table as an IMAGE + full CSV ─────────────────────────
// The monospace-code-block export above works for narrow tables, but Slack section
// blocks cap at 3000 characters -- Overall's funnel summary is 24 columns, so it gets
// cut mid-row and the closing fence is lost. For an exec-facing post the table is
// therefore rendered in the browser from the real DOM (html-to-image, see
// src/lib/slackShare.js) and uploaded as a PNG, with the COMPLETE dataset alongside it
// as a CSV -- nothing truncated on either side.
//
// Files require a BOT token: an Incoming Webhook cannot upload. Upload is Slack's
// 3-step external flow, and both files are completed in ONE call so the result is a
// single message: comment, image preview, CSV attachment.
async function slackUploadFile(token, { filename, buffer, title }) {
  const q = new URLSearchParams({ filename, length: String(buffer.length) })
  const g = await fetch('https://slack.com/api/files.getUploadURLExternal?' + q.toString(), {
    method: 'POST', headers: { Authorization: 'Bearer ' + token },
  })
  const gd = await g.json().catch(() => ({}))
  if (!gd.ok) {
    const why = gd.error === 'missing_scope'
      ? 'the Slack app needs the files:write scope -- add it, then reinstall the app to the workspace'
      : (gd.error || 'unknown error')
    throw new Error('Slack upload URL: ' + why)
  }
  const put = await fetch(gd.upload_url, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buffer,
  })
  if (!put.ok) throw new Error('Slack file upload failed (' + put.status + ')')
  return { id: gd.file_id, title: title || filename }
}

async function slackCompleteUpload(token, { files, channel, initialComment, threadTs }) {
  const res = await fetch('https://slack.com/api/files.completeUploadExternal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
    body: JSON.stringify(Object.assign({ files, channel_id: channel },
      initialComment ? { initial_comment: initialComment } : {},
      threadTs ? { thread_ts: threadTs } : {})),
  })
  const d = await res.json().catch(() => ({}))
  if (!d.ok) {
    const hints = {
      not_in_channel: 'the bot is not in ' + channel + ' yet -- run "/invite @pm_analyst" there',
      channel_not_found: 'channel ' + channel + ' not found -- use its channel ID (e.g. C0123ABCD)',
      missing_scope: 'the Slack app needs the files:write scope -- add it, then reinstall the app',
    }
    throw new Error('Slack: ' + (hints[d.error] || d.error || 'unknown error'))
  }
  return d
}

// The comment carries the headline numbers so the message stands on its own in the feed
// (and in a mobile notification) before anyone opens the image.
function buildTableShareComment({ title, subtitle, summary, rowCount, askedBy, isTest, degraded }) {
  const lines = []
  if (isTest) lines.push(':test_tube: *Test post* -- sent to the test channel to check formatting.')
  lines.push('*📊 ' + title + '*')
  if (subtitle) lines.push(subtitle)
  // summary is either a flat list of {label,value} or, now, a list of lists --
  // one inner list per line of the message.
  const groups = Array.isArray(summary) && Array.isArray(summary[0]) ? summary : [summary || []]
  const rendered = groups
    .map(g => (g || []).filter(s => s && s.label).map(s => '*' + s.label + '*  ' + s.value).join('   \u00b7   '))
    .filter(Boolean)
  if (rendered.length) lines.push('', ...rendered)
  lines.push('', '_' + rowCount + ' row' + (rowCount === 1 ? '' : 's') + '  \u00b7  every column is in the attached CSV_')
  if (degraded) lines.push('_Image scaled down to fit the upload size limit._')
  return lines.join('\n')
}

// Slack's own table block. A row is capped at 20 cells, a table at 100 rows, and
// all table cells in one message at 10,000 characters -- the caller therefore
// sends a trimmed column set. Header, TOTAL and the band subtotals go through
// rich_text so they can be bold; every other cell is cheap raw_text.
function slackTableBlock(table) {
  // Slack rejects an empty text run inside a table cell, so a blank travels as a
  // non-breaking space instead of failing the whole post.
  const txt = v => { const t = String(v == null ? '' : v); return t === '' ? '\u00a0' : t }
  const cell = (v, strong) => strong
    ? { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: txt(v), style: { bold: true } }] }] }
    : { type: 'raw_text', text: txt(v) }
  const cols = table.columns || []
  const strong = new Set(table.strongRows || [])
  const rows = [cols.map(c => cell(c, true))]
  ;(table.rows || []).slice(0, 99).forEach((r, i) => rows.push(r.map(v => cell(v, strong.has(i)))))
  // Long first-column labels (ad names) must wrap or the table scrolls off-screen;
  // short ones (channel, corridor) read better on a single line.
  return { type: 'table', column_settings: cols.map((_, i) => (i === 0 ? { is_wrapped: !!table.wrapFirst } : { align: 'right' })), rows }
}

async function slackPostBlocks(token, channel, text, blocks, threadTs) {
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
    body: JSON.stringify(threadTs ? { channel, text, blocks, thread_ts: threadTs } : { channel, text, blocks }),
  })
  const d = await res.json().catch(() => ({}))
  if (!d.ok) throw new Error('Slack: ' + (d.error || 'message rejected'))
  return d.ts
}

// ── Slack: @mention Q&A on the Overall dashboard, AI-powered ────────────────────
// Someone @pm_analyst's the bot in any channel it's in and asks a question about
// Overall (spend/leads/QLs/CPQL/by-source/why-did-it-change) -- Claude decides
// what to fetch via the same get_overall_totals/analyze_campaign_contribution
// tools Ask AI itself uses (imported from ask-ai.mjs, not duplicated), writes the
// explanation, and THIS code -- not Claude -- renders the actual numbers it
// returned into a real Slack table block, so the table is always exact.
const OVERALL_QA_SYSTEM = today => `You are Quantum's Slack assistant, answering one question at a time in a Slack channel.

You can ONLY answer questions about the Overall marketing dashboard: spend, leads, Total QL (qualified leads), applications, offers, deposits, RAUs, CPL, CPQL, CPA, broken down by source/channel if asked, and "why did it change" contribution analysis. If asked about anything else (Meta Ads/Google Ads specifics, QL Ops, B2C revenue or cash flow, or anything unrelated), say plainly that you can currently only answer Overall-dashboard questions -- do not guess or make up a number for something outside that.

Today's date is ${today}. All figures are in Indian Rupees (₹). Resolve relative dates (today, yesterday, this month, last month, a named month) to real YYYY-MM-DD ranges yourself before calling a tool.

Use get_overall_totals for a direct "what was X" question. Use analyze_campaign_contribution only for a "why did it change" / "what's driving it" question between two periods. If the user names a specific campaign, product line, or keyword (not one of the six Sources: Meta Ads, Google Ads, Remarketing, Affiliate, Organic, Other), call get_overall_totals again with campaign_contains set to that term instead of saying it isn't tracked -- only say a term is unsupported after that retry also finds nothing.

Keep your answer to 1-4 short sentences, in plain text (no markdown table, no bullet list of raw numbers) -- the exact figures from your tool call are rendered as a real table separately, right under your answer, so do not restate every number yourself. If a tool call fails or returns no data, say so plainly instead of guessing.`

function fmtN(n) { return n == null ? '-' : Math.round(n).toLocaleString('en-IN') }

// get_overall_totals's {rows:[{label,spend,leads,totalQL,cpl,cpql,cpa,apps,offers,deposits,raus}], group_by:'none'|'source'|'campaign'}
function overallTotalsTable(result) {
  const rows = Array.isArray(result?.rows) ? result.rows : []
  if (!rows.length) return null
  const firstCol = result.group_by === 'campaign' ? 'Campaign' : result.group_by === 'source' ? 'Source' : 'Total'
  return {
    columns: [firstCol, 'Spend', 'Leads', 'Total QL', 'CPQL', 'CPL', 'Applications', 'Offers', 'Deposits', 'RAUs'],
    rows: rows.map(r => [r.label, fmtINR(r.spend), fmtN(r.leads), fmtN(r.totalQL), r.cpql == null ? '-' : fmtINR(r.cpql), r.cpl == null ? '-' : fmtINR(r.cpl), fmtN(r.apps), fmtN(r.offers), fmtN(r.deposits), fmtN(r.raus)]),
    wrapFirst: result.group_by === 'campaign',
  }
}

// analyze_campaign_contribution's {contributors:[{campaign,channel,currentQL,previousQL,deltaQL,shareOfChangePct,cpql,action}]}
function contributionTable(result) {
  const rows = Array.isArray(result?.contributors) ? result.contributors : []
  if (!rows.length) return null
  return {
    columns: ['Campaign', 'Channel', 'Total QL', 'vs prev', 'Δ QL', 'Share', 'CPQL', 'Action'],
    rows: rows.map(r => [r.campaign, r.channel, fmtN(r.currentQL), fmtN(r.previousQL), (r.deltaQL >= 0 ? '+' : '') + fmtN(r.deltaQL), (r.shareOfChangePct == null ? '-' : r.shareOfChangePct + '%'), r.cpql == null ? '-' : fmtINR(r.cpql), r.action || '-']),
    wrapFirst: true,
  }
}

// TESTING GATE -- this feature is still being tried out, so it stays active in
// ONLY this one channel (#voxpath) no matter how many other channels/groups the
// bot gets invited to in the meantime. A mention anywhere else is silently
// ignored (no reply at all, not even an error) rather than answering broadly.
// Remove this whole check (and the env override below) once out of testing.
const SLACK_QA_TEST_CHANNEL_ID = process.env.SLACK_QA_TEST_CHANNEL_ID || 'C0B6FKV1XEJ' // #voxpath

// Every Slack thread this bot has ever replied in, so a plain follow-up typed
// in that thread (no re-mention) can be recognised as ours and answered with
// context, instead of either being ignored or the bot answering every message
// in the channel. turns is capped to the last 6 exchanges client-side.
async function loadQaThread(channel, threadTs) {
  try {
    const url = `${SUPABASE_URL}/rest/v1/slack_qa_threads?select=turns&channel=eq.${encodeURIComponent(channel)}&thread_ts=eq.${encodeURIComponent(threadTs)}`
    const r = await fetch(url, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
      signal: AbortSignal.timeout(5000),
    })
    if (!r.ok) return []
    const rows = await r.json().catch(() => [])
    return Array.isArray(rows?.[0]?.turns) ? rows[0].turns : []
  } catch { return [] }
}
async function saveQaThread(channel, threadTs, turns) {
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/slack_qa_threads`, {
      method: 'POST',
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ channel, thread_ts: threadTs, turns: turns.slice(-6), updated_at: new Date().toISOString() }),
      signal: AbortSignal.timeout(5000),
    })
  } catch { /* thread memory is a nice-to-have -- a failed save must not break the reply that already went out */ }
}

// A Claude + tool-use round trip is 5-20s -- long enough that the channel
// otherwise goes silent with no sign the message was even seen. Post a
// placeholder immediately and let the caller EDIT that same message in place
// (chat.update) once the real answer is ready, rather than posting a second
// message -- falls back to a normal new post if the placeholder itself fails.
async function postPlaceholder(token, channel, threadTs) {
  let placeholderTs = null
  try {
    placeholderTs = await slackPostBlocks(token, channel, 'Checking Overall data…', [
      { type: 'section', text: { type: 'mrkdwn', text: ':mag: Checking Overall data…' } },
    ], threadTs)
  } catch {}
  return (fallbackText, blocks) => placeholderTs
    ? slackUpdateBlocks(token, channel, placeholderTs, fallbackText, blocks)
    : slackPostBlocks(token, channel, fallbackText, blocks, threadTs)
}

// The shared core behind both an @mention and a plain thread follow-up:
// build the question (with prior turns as context, if any), run the same
// Claude + tool-use loop, render whichever tool call returned real data into
// a table, deliver it, then remember this exchange for the NEXT follow-up.
async function answerOverallQuestion({ channel, threadTs, question, priorTurns, deliver }) {
  try {
    const today = new Date().toISOString().slice(0, 10)
    const historyText = (priorTurns || []).map(t => `Q: ${t.q}\nA: ${t.a}`).join('\n\n')
    const userText = historyText ? `Conversation so far in this thread:\n${historyText}\n\nFollow-up question: ${question}` : question
    const { text, toolLog } = await runAgentToolLoop({
      system: [{ type: 'text', text: OVERALL_QA_SYSTEM(today) }],
      userText,
      tools: [OVERALL_TOTALS_TOOL, CONTRIBUTION_TOOL],
      agentId: 'slack_overall_qa',
    })
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: (text || 'I could not find an answer for that.').slice(0, 2900) } }]
    // Render the table from whichever tool call actually returned usable data,
    // most recent first -- Claude's OWN text never carries the numbers, so the
    // table is always exactly what the tool returned, not what the model recalled.
    const lastGood = [...(toolLog || [])].reverse().find(t => t.result && !t.result.error && (Array.isArray(t.result.rows) || Array.isArray(t.result.contributors)))
    if (lastGood) {
      const table = lastGood.name === 'get_overall_totals' ? overallTotalsTable(lastGood.result) : contributionTable(lastGood.result)
      if (table) blocks.push(slackTableBlock(table))
    }
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: ':information_source: AI-generated from Overall’s live data - verify anything decision-critical on the dashboard.' }] })
    await deliver((text || 'Overall answer').slice(0, 200), blocks)
    await saveQaThread(channel, threadTs, [...(priorTurns || []), { q: question, a: (text || '').slice(0, 800) }])
  } catch (e) {
    await deliver("Sorry, I couldn't pull that up.", [
      { type: 'section', text: { type: 'mrkdwn', text: "Sorry, I couldn't pull that up just now (" + String(e.message || 'error').slice(0, 150) + ').' } },
    ]).catch(() => {})
  }
}

async function handleSlackAppMention(event) {
  if (event.channel !== SLACK_QA_TEST_CHANNEL_ID) return
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) return
  const channel = event.channel
  const threadTs = event.thread_ts || event.ts
  // Slack's raw mention text always leads with the literal <@BOTID> token.
  const question = String(event.text || '').replace(/<@[^>]+>/g, '').trim()
  if (!question) {
    await slackPostBlocks(token, channel, 'Ask me about Overall.', [
      { type: 'section', text: { type: 'mrkdwn', text: "Ask me something about Overall - spend, leads, QLs, CPQL, by source, or what's driving a change." } },
    ], threadTs).catch(() => {})
    return
  }
  // A re-mention INSIDE a thread we already answered in still gets that
  // thread's history, same as a plain follow-up would.
  const priorTurns = event.thread_ts ? await loadQaThread(channel, event.thread_ts) : []
  const deliver = await postPlaceholder(token, channel, threadTs)
  await answerOverallQuestion({ channel, threadTs, question, priorTurns, deliver })
}

// A plain reply typed in a thread, with no @mention at all -- Slack's
// message.groups event (see the Event Subscriptions setup this needs). Filtered
// hard: only inside the test channel, never a bot message (including our own
// replies, which would otherwise trigger themselves), only an actual threaded
// reply (not a fresh top-level message), and only when we genuinely have prior
// history for that exact thread -- otherwise this is unrelated channel chatter
// the bot was never asked about and must leave alone.
async function handleSlackThreadReply(event) {
  if (event.channel !== SLACK_QA_TEST_CHANNEL_ID) return
  if (event.bot_id || event.subtype) return
  if (!event.thread_ts || event.thread_ts === event.ts) return
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) return
  const priorTurns = await loadQaThread(event.channel, event.thread_ts)
  if (!priorTurns.length) return
  const question = String(event.text || '').trim()
  if (!question) return
  const deliver = await postPlaceholder(token, event.channel, event.thread_ts)
  await answerOverallQuestion({ channel: event.channel, threadTs: event.thread_ts, question, priorTurns, deliver })
}

// ---- Quantum Slack Home tab (AI-free menu of fixed reports) ------------------
// See lib/slackHome.mjs. Opening the Home tab publishes the menu; a button runs a
// fixed report for people who are allowed to see that dashboard.
async function handleSlackHomeOpened(event) {
  const token = process.env.SLACK_BOT_TOKEN
  if (!token || !event.user || event.tab === 'messages') return
  await publishHome(token, event.user, menuBlocks())
}

async function handleSlackHomeAction(payload) {
  const token = process.env.SLACK_BOT_TOKEN
  const userId = payload.user && payload.user.id
  const action = (payload.actions || [])[0]
  if (!token || !userId || !action) return
  if (action.action_id === 'qh_menu') return publishHome(token, userId, menuBlocks())
  const rep = HOME_REPORTS.find(r => r.id === action.value)
  if (!rep) return
  const user = await resolveQuantumUser(token, userId)
  if (!canRun(user, rep)) {
    return publishHome(token, userId, menuBlocks({ notice: ':lock: You do not have access to *' + rep.group + '* in Quantum. Ask an admin to grant it, then try again.' }))
  }
  await publishHome(token, userId, [
    { type: 'header', text: { type: 'plain_text', text: rep.group + ' - ' + rep.label } },
    { type: 'section', text: { type: 'mrkdwn', text: ':hourglass_flowing_sand: Pulling the latest numbers…' } },
  ]).catch(() => {})
  try {
    const result = await buildHomeReport(rep.id, { fetchOverallTotals, overallTotalsTable })
    try {
      await publishHome(token, userId, homeReportBlocks(result, { tableBlock: slackTableBlock }))
    } catch {
      // If Slack rejects a native table inside a Home view, fall back to a plain monospace table.
      await publishHome(token, userId, homeReportBlocks(result, { asText: true }))
    }
  } catch (e) {
    await publishHome(token, userId, menuBlocks({ notice: ':warning: Could not build that report just now (' + String(e.message || 'error').slice(0, 140) + '). Try again in a moment.' })).catch(() => {})
  }
}

async function readRawBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

// v0=HMAC-SHA256("v0:{timestamp}:{raw body}", signing secret) -- Slack's own
// request-signing scheme. A >5-minute-old timestamp is rejected too, so a
// captured request can't be replayed later.
function verifySlackSignature(rawBody, timestamp, signature) {
  const secret = process.env.SLACK_SIGNING_SECRET
  if (!secret || !timestamp || !signature) return false
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false
  const base = `v0:${timestamp}:${rawBody.toString('utf8')}`
  const expected = 'v0=' + crypto.createHmac('sha256', secret).update(base).digest('hex')
  try { return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature)) } catch { return false }
}

async function slackUpdateBlocks(token, channel, ts, text, blocks) {
  const res = await fetch('https://slack.com/api/chat.update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ channel, ts, text, blocks }),
  })
  const d = await res.json().catch(() => ({}))
  if (!d.ok) throw new Error('Slack update: ' + (d.error || 'rejected'))
  return d.ts
}

async function slackPostTable(token, channel, text, table) {
  return slackPostBlocks(token, channel, text, [
    { type: 'section', text: { type: 'mrkdwn', text } },
    slackTableBlock(table),
  ])
}

async function handleSlackExportImage(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })

  // Same per-page gate as handleSlackExport: a real PAGE_LIST id from the caller, and
  // admin-only when an older caller sends none, rather than silently allowing.
  const { dashboardId, slackTarget, filename, title, subtitle, summary, pngBase64, csv, rowCount, pixelRatio, table } = req.body || {}
  if (!dashboardId ? me.role !== 'admin' : !canAccessDashboard(me.role, dashboardId)) {
    return res.status(403).json({ error: 'Forbidden' })
  }
  if (!pngBase64) return res.status(400).json({ error: 'No table image to send' })

  const cfg = await getReportConfig()
  const hook = resolveSlackTarget(cfg, slackTarget)
  if (hook.mode !== 'bot' || !hook.channel) {
    return res.status(400).json({ error: 'Posting a table image needs SLACK_BOT_TOKEN plus a channel (files:write) -- an Incoming Webhook cannot upload files.' })
  }

  const logType = hook.isTest ? 'slack table image (test)' : 'slack table image'
  try {
    const stamp = new Date().toISOString().slice(0, 10)
    const base = String(filename || 'export').replace(/[^a-z0-9._-]+/gi, '-')
    const label = title || base
    const files = [await slackUploadFile(hook.token, {
      filename: base + '-' + stamp + '.png', buffer: Buffer.from(pngBase64, 'base64'), title: label,
    })]
    if (csv) files.push(await slackUploadFile(hook.token, {
      filename: base + '-' + stamp + '.csv', buffer: Buffer.from(String(csv), 'utf8'), title: label + ' (full data)',
    }))
    const comment = buildTableShareComment({
      title: label, subtitle, summary, rowCount: rowCount || 0, askedBy: me.email,
      isTest: hook.isTest, degraded: pixelRatio ? pixelRatio < 2 : false,
    })
    // Lead with Slack's own table so the numbers are readable and copyable in the
    // client, then hang the PNG and the all-columns CSV in that message's thread. If
    // the table block is rejected, fall back to the old files-with-comment post so a
    // send never fails outright.
    let threadTs = null
    if (table && Array.isArray(table.rows) && table.rows.length) {
      try { threadTs = await slackPostTable(hook.token, hook.channel, comment, table) } catch (_) { threadTs = null }
    }
    await slackCompleteUpload(hook.token, {
      files, channel: hook.channel, threadTs,
      initialComment: threadTs ? null : comment,
    })
    await logReport({ report_type: logType, recipients: ['slack:' + hook.label], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, success: true, channel: hook.label })
  } catch (e) {
    await logReport({ report_type: logType, recipients: ['slack:' + hook.label], status: 'failed', error: e.message, triggered_by: me.email })
    return res.status(500).json({ error: e.message })
  }
}

// A report is a SEQUENCE of messages posted top-level, in order, from a single click.
// Each one may carry its own native table. The image and the CSV hang in the thread of
// whichever message asked for them, so the channel itself stays readable.
// A report message can carry, in this order: a lead-in section, a two-column field
// grid, a follow-up section, Slack's own table, a native chart and a small context
// footer. Fields are what keeps the KPI grid aligned -- Slack lays them out itself,
// so it survives a phone screen in a way space-padded text does not.
// The chart object carries a `unit` that only our own canvas renderer reads.
// Slack rejects a block holding a key it does not know, so it is dropped here.
function nativeChartBlock(c) {
  return { type: 'data_visualization', title: c.title, chart: c.chart }
}

// Slack caps a section at 3000 characters and quietly drops the rest, which
// would take the footer off the end of a long report. Split on blank lines
// instead, and never inside a code fence, so nothing is lost silently.
function mrkdwnSections(t) {
  const s = String(t || '')
  if (s.length <= 2900) return [s]
  const out = []
  let cur = ''
  let open = false
  s.split('\n\n').forEach(function (p) {
    const cand = cur ? cur + '\n\n' + p : p
    if (!open && cur && cand.length > 2900) { out.push(cur); cur = p } else { cur = cand }
    if (((p.match(/```/g) || []).length) % 2) open = !open
  })
  if (cur) out.push(cur)
  return out.map(function (x) { return x.slice(0, 2900) })
}

function reportBlocks(m, opts) {
  const clip = t => String(t || '').slice(0, 2900)
  const blocks = []
  // A leading divider gives a consecutive top-level post from the same bot some
  // visual space from the one before it -- Slack otherwise groups same-bot posts
  // tightly with no visible gap (2026-09-10, asked for directly on V8/V9's second
  // message). Pushed before anything else so it survives every degrade level below,
  // including the bare fallback.
  if (m.leadingDivider) blocks.push({ type: 'divider' })
  let hasText = false
  if (m.text) mrkdwnSections(m.text).forEach(function (t) { blocks.push({ type: 'section', text: { type: 'mrkdwn', text: t } }); hasText = true })
  if (opts.bare) return hasText ? blocks : blocks.concat([{ type: 'section', text: { type: 'mrkdwn', text: clip(m.label || 'Report') } }])
  // A section takes at most 10 fields, so a longer grid simply continues in the next.
  const fields = Array.isArray(m.fields) ? m.fields.filter(Boolean).slice(0, 20) : []
  for (let i = 0; i < fields.length; i += 10) {
    blocks.push({ type: 'section', fields: fields.slice(i, i + 10).map(f => ({ type: 'mrkdwn', text: String(f).slice(0, 2000) })) })
  }
  if (m.after) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: clip(m.after) } })
  if (opts.table && m.table && Array.isArray(m.table.rows) && m.table.rows.length) blocks.push(slackTableBlock(m.table))
  if (opts.chart === 'image' && m.chartFileId) {
    blocks.push({
      type: 'image',
      slack_file: { id: m.chartFileId },
      alt_text: String((m.chart && m.chart.title) || 'Chart').slice(0, 200),
    })
  } else if (opts.chart && m.chart && m.chart.type === 'data_visualization') {
    blocks.push(nativeChartBlock(m.chart))
  }
  if (m.context) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: clip(m.context) }] })
  return blocks
}

// Charts are the newest block type in this file and a workspace that cannot render
// one rejects the whole post. So a message degrades rather than fails: full layout,
// then without the chart, then without the table, then as the lead section alone.
// Slack will not colour its own chart and will not print the value on a bar,
// and this report is read on a phone. So we have a picture of our own -- brand
// ramp, every number written on it -- and it goes underneath the message it
// belongs to, full width, no tap needed.
async function slackUploadChartPng(token, channel, m) {
  try {
    const up = await slackUploadFile(token, {
      filename: 'chart-' + Date.now() + '.png',
      buffer: Buffer.from(m.chartPng, 'base64'),
      title: (m.chart && m.chart.title) || 'Chart',
    })
    await slackCompleteUpload(token, { files: [up], channel })
    // Slack lands a shared file a beat after it says yes. Without this the
    // pictures all pile up at the end instead of sitting under their message.
    await new Promise(r => setTimeout(r, 4000))
  } catch (e) {
    // The picture is a bonus. If Slack will not take it the report still reads.
  }
}

async function slackPostReportMessage(token, channel, m) {
  const fallbackText = String(m.text || m.label || 'Report').slice(0, 2900)
  // A version may hand over a finished Block Kit payload instead of the
  // { text, fields, table, chart } shape every builder used until now. Nothing
  // that exists today sets m.blocks, so every current report falls straight
  // through to the renderer below and behaves exactly as it did before.
  // The newer block types are not enabled in every workspace, so this degrades
  // the same way the rest of this file does: the full layout first, then only
  // the blocks Slack has shipped everywhere, then the plain text fallback.
  if (Array.isArray(m.blocks) && m.blocks.length) {
    const rawBlocks = m.leadingDivider ? [{ type: 'divider' }].concat(m.blocks) : m.blocks
    const EVERYWHERE = new Set(['header', 'section', 'divider', 'context', 'actions', 'image', 'rich_text'])
    const safe = rawBlocks.filter(b => b && EVERYWHERE.has(b.type))
    const tries = safe.length && safe.length < rawBlocks.length ? [rawBlocks, safe] : [rawBlocks]
    let blockErr = null
    let blockTs = null
    for (const bl of tries) {
      try { blockTs = await slackPostBlocks(token, channel, fallbackText, bl); break }
      catch (e) { blockErr = e }
    }
    if (!blockTs) throw blockErr || new Error('Slack: message rejected')
    // A Block Kit message can carry a chart of its own too. It used to return
    // here, which quietly skipped the upload below, so the brand-ramp picture
    // never reached the channel.
    if (m.chartPng) await slackUploadChartPng(token, channel, m)
    return blockTs
  }
  // Slack will not colour its own chart and will not print the value on a bar,
  // and this report is read on a phone. So when we have a picture of our own --
  // brand ramp, every number written on it -- we leave Slack's chart out of the
  // message and post ours straight underneath, full width, no tap needed.
  const ownChart = !!m.chartPng
  const attempts = ownChart
    ? [{ table: true, chart: false }, { table: false, chart: false }, { bare: true }]
    : [{ table: true, chart: true }, { table: true, chart: false }, { table: false, chart: false }, { bare: true }]
  let ts = null
  let lastErr = null
  for (const opt of attempts) {
    try { ts = await slackPostBlocks(token, channel, fallbackText, reportBlocks(m, opt)); break }
    catch (e) { lastErr = e }
  }
  if (!ts) throw lastErr || new Error('Slack: message rejected')

  if (ownChart) await slackUploadChartPng(token, channel, m)
  return ts
}

// -- The CEO-channel PIN ------------------------------------------------------
// Threat model, and why it is built exactly this way:
//  * app_preferences is readable with the app's public key, so the PIN itself is
//    never stored. What is stored is a PBKDF2-SHA512 verifier, and that verifier
//    is then HMACd with a pepper that only ever exists in the server env.
//    Reading the row therefore buys an attacker nothing: without the pepper a
//    six-digit space cannot be walked offline.
//  * The whole record -- verifier AND failure counters -- is signed with the same
//    pepper. Editing the row to wipe a lockout invalidates the signature, and an
//    invalid record fails CLOSED: no PIN, no send.
//  * 310k PBKDF2 iterations put real cost on every online guess, on top of a
//    five-strike lockout that doubles in length each time it trips.
//  * The PIN travels once, in the POST body of the send itself, over HTTPS. It is
//    never a query parameter, never logged, never persisted in the browser, and
//    never echoed back in any response.
//  * Every attempt, pass or fail, lands in report_logs against the signed-in
//    email, so there is an audit trail without the PIN ever appearing in it.
const CEO_PIN_KEY = 'slack_ceo_pin'
const PIN_ITER = 310000
const PIN_KEYLEN = 32
const PIN_MAX_FAILS = 5
const PIN_LOCK_BASE_MIN = 15
const PIN_MIN_LEN = 6
const PIN_MAX_LEN = 12

// A dedicated pepper is the right answer; SUPABASE_SERVICE_KEY is the fallback so
// this works with zero extra setup. The record notes which one was used, so moving
// to a dedicated pepper later cannot silently invalidate a live PIN.
function pinPepper() {
  if (process.env.SLACK_CEO_PIN_PEPPER) return { key: process.env.SLACK_CEO_PIN_PEPPER, id: 'env' }
  return { key: SUPABASE_SERVICE_KEY || '', id: 'svc' }
}
function pepperFor(id) {
  if (id === 'env') return process.env.SLACK_CEO_PIN_PEPPER || ''
  return SUPABASE_SERVICE_KEY || ''
}
async function pinDerive(crypto, pin, salt, iter, pepId) {
  const raw = await new Promise((resolve, reject) => {
    crypto.pbkdf2(String(pin), Buffer.from(String(salt), 'base64'), iter, PIN_KEYLEN, 'sha512',
      (e, k) => (e ? reject(e) : resolve(k)))
  })
  return crypto.createHmac('sha256', pepperFor(pepId)).update(raw).digest('base64')
}
function pinSign(crypto, b64Body, pepId) {
  return crypto.createHmac('sha256', pepperFor(pepId)).update(b64Body).digest('hex')
}
function pinSame(crypto, a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b))
  if (x.length !== y.length) return false
  return crypto.timingSafeEqual(x, y)
}

async function prefRead(key) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/app_preferences?select=value&key=eq.${encodeURIComponent(key)}&limit=1`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
    })
    const rows = (await r.json()) || []
    return rows[0] ? rows[0].value : null
  } catch { return null }
}
async function prefWrite(key, value, byEmail) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/app_preferences`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ key, value, updated_by: byEmail || 'system', updated_at: new Date().toISOString() }),
  })
  if (!r.ok) throw new Error('Could not write the PIN record')
}
async function pinRecordRead(crypto) {
  const raw = await prefRead(CEO_PIN_KEY)
  if (!raw) return { state: 'unset' }
  let outer, body
  try { outer = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return { state: 'invalid' } }
  if (!outer || !outer.b || !outer.t) return { state: 'invalid' }
  try { body = JSON.parse(Buffer.from(String(outer.b), 'base64').toString('utf8')) } catch { return { state: 'invalid' } }
  if (!body || !body.hash || !body.salt) return { state: 'invalid' }
  if (!pinSame(crypto, outer.t, pinSign(crypto, String(outer.b), body.pep))) return { state: 'invalid' }
  return { state: 'ok', body }
}
async function pinRecordWrite(crypto, body, byEmail) {
  const b = Buffer.from(JSON.stringify(body), 'utf8').toString('base64')
  await prefWrite(CEO_PIN_KEY, JSON.stringify({ b, t: pinSign(crypto, b, body.pep) }), byEmail)
}
function pinLockMs(body) {
  const until = body && body.lockUntil ? Date.parse(body.lockUntil) : 0
  return until > Date.now() ? until - Date.now() : 0
}

// Turns away the PINs a guesser tries first, rather than letting somebody put
// 123456 on the one channel that matters most.
function pinWeakness(pin) {
  const t = String(pin || '')
  if (!/^[0-9]+$/.test(t)) return 'Digits only.'
  if (t.length < PIN_MIN_LEN) return `Use at least ${PIN_MIN_LEN} digits.`
  if (t.length > PIN_MAX_LEN) return `Use at most ${PIN_MAX_LEN} digits.`
  if (new Set(t.split('')).size < 3) return 'Use at least 3 different digits.'
  const run = step => t.split('').every((c, i) => i === 0 || ((Number(c) - Number(t[i - 1]) + 10) % 10) === step)
  if (run(1) || run(9)) return 'Runs like 123456 or 654321 are the first thing anyone tries.'
  if (t.length % 2 === 0 && t.slice(0, t.length / 2) === t.slice(t.length / 2)) return 'A repeated half is too easy to guess.'
  if (['112233', '121212', '123123', '147258', '159753', '696969', '778899'].includes(t)) return 'That PIN is on every guess list.'
  return ''
}

// { ok:true } or { ok:false, code, message, failsLeft?, lockedForSec? }.
// Fails closed on every unexpected condition.
async function verifyCeoPin(pin, byEmail) {
  const crypto = await import('node:crypto')
  const rec = await pinRecordRead(crypto)
  if (rec.state === 'unset') {
    return { ok: false, code: 'no_pin', message: 'No CEO PIN is set yet. An admin has to set it in Settings > Reports before this channel can be used.' }
  }
  if (rec.state === 'invalid') {
    return { ok: false, code: 'tampered', message: 'The CEO PIN record does not verify. An admin has to set the PIN again in Settings > Reports.' }
  }
  const body = rec.body
  const held = pinLockMs(body)
  if (held > 0) {
    return { ok: false, code: 'locked', lockedForSec: Math.ceil(held / 1000), message: 'Too many wrong PINs. Locked for ' + Math.ceil(held / 60000) + ' more minute(s).' }
  }
  if (!/^[0-9]{4,20}$/.test(String(pin || ''))) {
    return { ok: false, code: 'wrong', failsLeft: Math.max(0, PIN_MAX_FAILS - (body.fails || 0)), message: 'Enter the PIN.' }
  }
  const got = await pinDerive(crypto, pin, body.salt, body.it || PIN_ITER, body.pep)
  if (pinSame(crypto, got, body.hash)) {
    body.fails = 0
    body.lockUntil = null
    body.lastOkAt = new Date().toISOString()
    body.lastOkBy = byEmail || null
    await pinRecordWrite(crypto, body, byEmail)
    return { ok: true }
  }
  body.fails = (body.fails || 0) + 1
  body.lastFailAt = new Date().toISOString()
  let lockedForSec = 0
  if (body.fails >= PIN_MAX_FAILS) {
    body.lockLevel = Math.min((body.lockLevel || 0) + 1, 3)
    const mins = PIN_LOCK_BASE_MIN * Math.pow(2, body.lockLevel - 1)
    body.lockUntil = new Date(Date.now() + mins * 60000).toISOString()
    body.fails = 0
    lockedForSec = mins * 60
  }
  await pinRecordWrite(crypto, body, byEmail)
  if (lockedForSec) {
    return { ok: false, code: 'locked', lockedForSec, message: 'Too many wrong PINs. Locked for ' + Math.round(lockedForSec / 60) + ' minutes.' }
  }
  return { ok: false, code: 'wrong', failsLeft: Math.max(0, PIN_MAX_FAILS - body.fails), message: 'That PIN is not right.' }
}

// Reports status (any signed-in user) and sets/changes the PIN (admin only).
// 'status' never returns the hash, the salt, the pepper, or anything derived
// from the PIN -- only whether one is set/locked -- so it's safe for anyone
// signed in to read: using a guarded channel is gated on the PIN itself
// (see handleSlackReport's guarded branch) plus the confirmation phrase, not
// on role, per direct instruction (2026-09-18): "every one can send slack
// report even with viewer access but they should know the pin obviously."
// CHANGING the PIN stays admin-only below -- deciding who's trusted with it
// going forward is a different, more sensitive act than using one someone
// already handed you.
async function handleCeoPin(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  const crypto = await import('node:crypto')
  const action = String((req.body && req.body.action) || 'status')
  if (action !== 'status' && me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })

  if (action === 'status') {
    const rec = await pinRecordRead(crypto)
    if (rec.state !== 'ok') return res.status(200).json({ set: false, invalid: rec.state === 'invalid' })
    const held = pinLockMs(rec.body)
    return res.status(200).json({
      set: true,
      setBy: rec.body.setBy || null,
      setAt: rec.body.setAt || null,
      digits: rec.body.len || null,
      pepper: rec.body.pep === 'env' ? 'dedicated' : 'service key',
      locked: held > 0,
      lockedForSec: Math.ceil(held / 1000),
      failsLeft: Math.max(0, PIN_MAX_FAILS - (rec.body.fails || 0)),
      lastOkAt: rec.body.lastOkAt || null,
      lastFailAt: rec.body.lastFailAt || null,
    })
  }

  if (action === 'set') {
    const pin = String((req.body && req.body.pin) || '')
    const bad = pinWeakness(pin)
    if (bad) return res.status(400).json({ error: bad })
    const rec = await pinRecordRead(crypto)
    // Changing a live PIN needs the live PIN. The recovery path for a forgotten
    // one is to rotate SLACK_CEO_PIN_PEPPER in Vercel: the record then stops
    // verifying, which lets an admin set a fresh PIN and locks out everyone who
    // only had the old one.
    if (rec.state === 'ok') {
      const chk = await verifyCeoPin(String((req.body && req.body.currentPin) || ''), me.email)
      if (!chk.ok) {
        await logReport({ report_type: 'ceo pin change refused', recipients: [me.email], status: 'failed', error: chk.code, triggered_by: me.email })
        return res.status(chk.code === 'locked' ? 429 : 401).json({
          error: chk.code === 'locked' ? chk.message : 'The current PIN is not right.',
          code: chk.code, failsLeft: chk.failsLeft || null, lockedForSec: chk.lockedForSec || null,
        })
      }
    }
    const pep = pinPepper()
    if (!pep.key) return res.status(500).json({ error: 'No server pepper available -- set SLACK_CEO_PIN_PEPPER in Vercel.' })
    const salt = crypto.randomBytes(16).toString('base64')
    const hash = await pinDerive(crypto, pin, salt, PIN_ITER, pep.id)
    await pinRecordWrite(crypto, {
      v: 1, alg: 'pbkdf2-sha512', it: PIN_ITER, salt, hash, pep: pep.id, len: pin.length,
      setBy: me.email, setAt: new Date().toISOString(), fails: 0, lockUntil: null, lockLevel: 0,
    }, me.email)
    await logReport({ report_type: 'ceo pin set', recipients: [me.email], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true })
  }

  return res.status(400).json({ error: 'Unknown action' })
}

// ── B2C daily report: automated 3pm send, gated behind a Slack-button approval ──
//
// The cron posts BOTH the P&L and Cash Flow full-particulars reports to the
// #dashboard-testing sandbox channel (never straight to the real, CEO-visible
// #b2c-leverage-core channel) with an "Approve" button attached to each
// message. Clicking that button IS the approval step -- no PIN/phrase modal
// here, since a human looking at the exact rendered report and pressing a
// real button in Slack already is the human-in-the-loop gate the user asked
// for. The PIN gate that protects the *manual* Send-to-Slack panel is a
// separate, complementary control for a different code path and is
// untouched by this.
//
// Built server-side, no browser: buildB2CServerContext (lib/b2cServerContext.mjs)
// ports the exact day/mtd/fy arithmetic CeoB2CDashboard.jsx computes
// client-side, so these numbers can never drift from what the page itself
// would show. No PNG table screenshot is sent (that needs a real DOM, which a
// cron has none of) -- the native Slack table block these builders produce
// already carries every line item, so nothing is lost, only the bonus image.
//
// api/crm-leads.js is bundled as CommonJS (its own top-of-file comment says
// so) -- a STATIC import of it from this ESM file risks the exact
// ERR_REQUIRE_ESM class of bug this repo has hit before, so it's reached only
// through a dynamic import(), same safe pattern used everywhere else in this
// codebase for this exact hazard.
async function fetchB2CDataSafe() {
  const { fetchB2CData } = await import('./crm-leads.js')
  return fetchB2CData()
}

// Runs lib/b2cDailyChecks.mjs on the data the report is built from. The Cash Flow
// statement checked is the one the chosen Daily Report version posts.
async function runB2CDailyChecks(data, throughDate, dailyVersionId) {
  const { checkB2CDaily } = await import('../lib/b2cDailyChecks.mjs')
  const { fetchB2CPmSrByDate } = await import('./crm-leads.js')
  const dv = B2C_DAILY_REPORT_VERSIONS.find(v => v.id === dailyVersionId) || B2C_DAILY_REPORT_VERSIONS.find(v => v.scheduled) || B2C_DAILY_REPORT_VERSIONS[0]
  const cf = dv.cashflowId === 'b2c_cashflow_v2' ? (data.cashflowStatementV2 || data.cashflowStatement) : data.cashflowStatement
  return checkB2CDaily({ pnlDays: (data.pnl && data.pnl.days) || [], pmByDate: await fetchB2CPmSrByDate(), cashflowStatement: cf, throughDate })
}

// Posts the B2C Daily Report straight to the approval destination (#b2c-leverage-core), with no
// Approve or PIN, but only if every sheet check in lib/b2cDailyChecks.mjs passes and the report has
// not already gone out today (IST). Used by the scheduled run in 'direct' mode and by the Slack
// trigger message. Returns { posted, destination, checks } or { alreadySent } or { problems, checks }.
async function b2cDailySentTodayIST(types) {
  const istMidnight = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) + 'T00:00:00+05:30').toISOString()
  const list = (types || ['b2c pnl report (approved)', 'b2c daily report (direct)']).map(t => '"' + t + '"').join(',')
  const r = await fetch(`${SUPABASE_URL}/rest/v1/report_logs?select=report_type&status=eq.sent&sent_at=gte.${encodeURIComponent(istMidnight)}&report_type=in.(${encodeURIComponent(list)})&limit=1`, {
    headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
  })
  if (!r.ok) throw new Error('could not read report_logs (' + r.status + ')')
  const rows = await r.json().catch(() => [])
  return Array.isArray(rows) && rows.length > 0
}

async function slackOpenDm(token, userId) {
  const d = await (await fetch('https://slack.com/api/conversations.open', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ users: userId }),
  })).json().catch(() => ({}))
  if (!d.ok || !d.channel || !d.channel.id) throw new Error('could not open a DM (' + (d.error || 'unknown') + ')')
  return d.channel.id
}

// Posts each B2C job (its table message, picture in that message's thread) to each person's DM
// from the bot. One person failing never stops the others; returns who got it.
async function postB2CJobsToDms(token, users, jobs) {
  const results = []
  for (const u of users) {
    try {
      const channel = await slackOpenDm(token, u.id)
      for (const job of jobs) {
        let parentTs = null
        for (const m of job.messages) { const t = await slackPostReportMessage(token, channel, m); if (!parentTs) parentTs = t }
        if (job.image && job.image.pngBase64) {
          try {
            const files = [await slackUploadFile(token, {
              filename: job.image.filename + '.png', buffer: Buffer.from(job.image.pngBase64, 'base64'), title: job.image.title || b2cImageTitle(job.statement),
            })]
            await slackCompleteUpload(token, { files, channel, threadTs: parentTs || undefined })
          } catch (e) { console.error('[b2c dm] picture upload failed for', u.id, e.message) }
        }
      }
      results.push({ id: u.id, name: u.name, ok: true })
    } catch (e) {
      results.push({ id: u.id, name: u.name, ok: false, error: e.message })
    }
  }
  return results
}

function dmFailureText(results) {
  return results.filter(r => !r.ok).map(r => (r.name || r.id) + ': ' + r.error).join('; ')
}

// The Approve button's label for the Daily Report's review copy: the DMs when they are set,
// otherwise the approval channel.
function b2cDailyApprovalLabel(cfg) {
  const dmUsers = parseDmUsers(cfg.b2c_daily_dm_users)
  if (dmUsers.length) return dmLabel(dmUsers)
  const approvalHook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), {})
  return approvalHook.mode === 'bot' && (approvalHook.channel || approvalHook.guarded) ? approvalDestinationLabel(approvalHook) : '(destination not configured)'
}

async function tryB2CDirectPost({ data, cfg, built, throughDate, dailyVersionId, sandboxHook, triggeredBy, auditThreadTs }) {
  if (await b2cDailySentTodayIST()) return { alreadySent: true }
  const checks = await runB2CDailyChecks(data, throughDate, dailyVersionId)
    .catch(e => ({ ok: false, problems: ['Checks could not run: ' + e.message] }))
  // 30 Dec 2026: with DM users set, the Daily Report goes to their DMs instead of the channel.
  const dmUsers = parseDmUsers(cfg.b2c_daily_dm_users)
  if (dmUsers.length) {
    if (!checks.ok) return { checks, problems: checks.problems }
    const token = process.env.SLACK_BOT_TOKEN
    if (!token) return { checks, problems: ['SLACK_BOT_TOKEN is not set.'] }
    const results = await postB2CJobsToDms(token, dmUsers, built)
    const failedAll = results.every(r => !r.ok)
    const failures = dmFailureText(results)
    await logReport({ report_type: failedAll ? 'b2c daily report (direct dm failed)' : 'b2c daily report (direct)', recipients: dmUsers.map(u => 'slack-dm:' + u.id), status: failedAll ? 'failed' : 'sent', error: failures ? failures.slice(0, 500) : undefined, triggered_by: triggeredBy })
    if (failedAll) return { checks, problems: ['Could not DM anyone: ' + failures] }
    const destination = dmLabel(dmUsers.filter(u => results.find(r => r.id === u.id && r.ok)))
    if (sandboxHook && sandboxHook.channel) {
      await slackPostBlocks(sandboxHook.token, sandboxHook.channel, 'B2C Daily Report sent by DM', [
        { type: 'section', text: { type: 'mrkdwn', text: ':white_check_mark: *B2C Daily Report sent by ' + destination + '* (through ' + checks.cutoff + '). All ' + checks.daysChecked + ' days of the month passed the checks.' + (failures ? '\n:warning: Not delivered: ' + failures : '') } },
      ], auditThreadTs).catch(() => {})
    }
    return { posted: true, destination: destination + (failures ? ' (not delivered: ' + failures + ')' : ''), checks }
  }
  const realHook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), { allowGuarded: true })
  if (!checks.ok || realHook.mode !== 'bot' || !realHook.channel) {
    return { checks, problems: checks.ok ? ['The destination channel is not available.'] : checks.problems }
  }
  for (const job of built) {
    let parentTs = null
    for (const m of job.messages) { const t = await slackPostReportMessage(realHook.token, realHook.channel, m); if (!parentTs) parentTs = t }
    if (job.image) {
      try {
        const files = [await slackUploadFile(realHook.token, {
          filename: job.image.filename + '.png', buffer: Buffer.from(job.image.pngBase64, 'base64'), title: 'Cash Flow statement',
        })]
        // 21 Dec 2026: the picture goes in the Cash Flow table's thread (was its own top-level message).
        await slackCompleteUpload(realHook.token, { files, channel: realHook.channel, threadTs: parentTs || undefined })
      } catch (e) { console.error('[b2c daily report] cashflow image upload (direct) failed', e.message) }
    }
  }
  const destination = approvalDestinationLabel(realHook)
  await logReport({ report_type: 'b2c daily report (direct)', recipients: ['slack:' + (realHook.label || '?')], status: 'sent', triggered_by: triggeredBy })
  // One line in the sandbox, so there is a record of what went out and why.
  if (sandboxHook && sandboxHook.channel) {
    await slackPostBlocks(sandboxHook.token, sandboxHook.channel, 'B2C Daily Report posted directly', [
      { type: 'section', text: { type: 'mrkdwn', text: ':white_check_mark: *B2C Daily Report posted directly to ' + destination + '* (through ' + checks.cutoff + '). All ' + checks.daysChecked + ' days of the month passed the checks.' } },
    ], auditThreadTs).catch(() => {})
  }
  return { posted: true, destination, checks }
}

// Posts the review copy of each built B2C job to the sandbox with Approve / Disapprove buttons
// (the image threaded under it). Shared by the Daily Report endpoint and the Slack trigger.
// Admin-only: re-posts ONLY the B2C Cash Flow report (table, picture threaded under it) to the
// approval destination. For when Finance corrects the Cash Flow after the Daily Report already went
// out and the old Cash Flow posts were deleted. Runs the same sheet checks first and posts nothing if
// any fail. { dryRun: true } returns the checks and messages without posting.
async function handleB2CCashflowResend(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  try {
    const data = await fetchB2CDataSafe()
    if (!data || data.configured === false) return res.status(500).json({ error: 'B2C sheet is not configured.' })
    const cfg = await getReportConfig()
    const dvId = (B2C_DAILY_REPORT_VERSIONS.find(v => v.scheduled) || B2C_DAILY_REPORT_VERSIONS[0]).id
    const built = await buildB2CDailyMessages(data, cfg, null, dvId)
    const job = built.find(j => j.statement === 'cashflow')
    const checks = await runB2CDailyChecks(data, null, dvId).catch(e => ({ ok: false, problems: ['Checks could not run: ' + e.message] }))
    const hook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), { allowGuarded: true })
    if (req.body && req.body.dryRun) return res.status(200).json({ ok: true, dryRun: true, checks, destination: hook.label, messages: job && job.messages, hasImage: !!(job && job.image) })
    if (!checks.ok) return res.status(409).json({ error: 'Checks failed, nothing posted.', checks })
    if (!job || hook.mode !== 'bot' || !hook.channel) return res.status(500).json({ error: 'Cash Flow report or destination not available.' })
    let parentTs = null
    for (const m of job.messages) {
      const ts = await slackPostReportMessage(hook.token, hook.channel, m)
      if (!parentTs) parentTs = ts
    }
    let imageOk = false
    if (job.image && parentTs) {
      const files = [await slackUploadFile(hook.token, {
        filename: job.image.filename + '.png', buffer: Buffer.from(job.image.pngBase64, 'base64'), title: 'Cash Flow statement',
      })]
      await slackCompleteUpload(hook.token, { files, channel: hook.channel, threadTs: parentTs })
      imageOk = true
    }
    await logReport({ report_type: 'b2c cashflow report (resend)', recipients: ['slack:' + (hook.label || '?')], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, destination: hook.label, channel: hook.channel, parentTs, imageInThread: imageOk, checks })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

// Admin-only (30 Dec 2026): sends the old Daily Report (Daily P&L + Cash Flow) through a given day
// to the people in b2c_daily_dm_users by DM, for a catch-up send. Same sheet checks for that day;
// posts nothing if any fail. Logged as 'b2c daily report (dm resend)', which the once-a-day guard
// ignores, so the day's own automatic send still goes. { dryRun: true } builds only; { only: [userId] }
// sends to just those recipients.
async function handleB2CDailyDmResend(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  try {
    const throughDate = String((req.body && req.body.throughDate) || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(throughDate)) return res.status(400).json({ error: 'throughDate (YYYY-MM-DD) is required.' })
    const data = await fetchB2CDataSafe()
    if (!data || data.configured === false) return res.status(500).json({ error: 'B2C sheet is not configured.' })
    const cfg = await getReportConfig()
    const only = Array.isArray(req.body && req.body.only) ? req.body.only.map(String) : null
    const users = parseDmUsers(cfg.b2c_daily_dm_users).filter(u => !only || only.includes(u.id))
    if (!users.length) return res.status(400).json({ error: only ? 'None of those people are DM recipients (b2c_daily_dm_users).' : 'No DM recipients set (b2c_daily_dm_users).' })
    const dvId = (B2C_DAILY_REPORT_VERSIONS.find(v => v.scheduled) || B2C_DAILY_REPORT_VERSIONS[0]).id
    const built = await buildB2CDailyMessages(data, cfg, throughDate, dvId)
    const checks = await runB2CDailyChecks(data, throughDate, dvId).catch(e => ({ ok: false, problems: ['Checks could not run: ' + e.message] }))
    const summary = built.map(j => ({ statement: j.statement, text: (j.messages[0] && j.messages[0].text || '').slice(0, 200), hasImage: !!(j.image && j.image.pngBase64) }))
    if (req.body && req.body.dryRun) return res.status(200).json({ ok: true, dryRun: true, recipients: dmLabel(users), checks, jobs: summary })
    if (!checks.ok) return res.status(409).json({ error: 'Checks failed, nothing sent.', checks })
    const token = process.env.SLACK_BOT_TOKEN
    if (!token) return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not set.' })
    const results = await postB2CJobsToDms(token, users, built)
    const okAny = results.some(r => r.ok)
    await logReport({ report_type: 'b2c daily report (dm resend)', recipients: users.map(u => 'slack-dm:' + u.id), status: okAny ? 'sent' : 'failed', error: dmFailureText(results).slice(0, 500) || undefined, triggered_by: me.email })
    return res.status(okAny ? 200 : 502).json({ ok: okAny, results, checks })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

// Admin-only (31 Dec 2026): sends the MTD version (MTD | FYTD | JFM | FY) by DM to the people in
// b2c_mtd_dm_users, outside the daily send: a test to one person, or a catch-up. Needs the Daily
// Report's sheet checks to pass and the New P&L tab to run to the same day. { dryRun: true } builds
// only ({ includeImage: true } also returns the picture); { only: [userId] } sends to just those.
// Logged as 'b2c new pnl mtd (dm manual)'.
async function handleB2CMtdDmSend(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  try {
    const data = await fetchB2CDataSafe()
    if (!data || data.configured === false) return res.status(500).json({ error: 'B2C sheet is not configured.' })
    const cfg = await getReportConfig()
    const only = Array.isArray(req.body && req.body.only) ? req.body.only.map(String) : null
    const users = parseDmUsers(cfg.b2c_mtd_dm_users).filter(u => !only || only.includes(u.id))
    if (!users.length) return res.status(400).json({ error: only ? 'None of those people are MTD recipients (b2c_mtd_dm_users).' : 'No MTD recipients set (b2c_mtd_dm_users).' })
    const built = await buildB2CNewPnlJobs(data, cfg)
    const dvId = (B2C_DAILY_REPORT_VERSIONS.find(v => v.scheduled) || B2C_DAILY_REPORT_VERSIONS[0]).id
    const checks = await runB2CDailyChecks(data, null, dvId).catch(e => ({ ok: false, problems: ['Checks could not run: ' + e.message] }))
    const problems = newPnlDirectProblems(checks, built.revenueTo)
    if (!built.mtdJob) problems.push('The New P&L tab has no MTD columns.')
    const m = built.mtdJob && built.mtdJob.messages[0]
    if (req.body && req.body.dryRun) {
      const sentToday = await b2cMtdSentTodayIds().catch(() => null)
      return res.status(200).json({ ok: !problems.length, dryRun: true, recipients: dmLabel(users), revenueTo: built.revenueTo, cutoff: checks.cutoff, problems,
        alreadySentToday: sentToday ? users.filter(u => sentToday.has(u.id)).map(u => u.name || u.id) : 'could not read report_logs',
        dailySendWouldGoTo: sentToday ? remainingDmUsers(parseDmUsers(cfg.b2c_mtd_dm_users), sentToday).map(u => u.name || u.id) : null,
        message: m ? { text: m.text, columns: m.table && m.table.columns, rows: m.table && m.table.rows } : null,
        imagePng: req.body.includeImage && built.mtdJob && built.mtdJob.image ? built.mtdJob.image.pngBase64 : undefined })
    }
    if (problems.length) return res.status(409).json({ error: 'Not sent.', problems })
    const token = process.env.SLACK_BOT_TOKEN
    if (!token) return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not set.' })
    const results = await postB2CJobsToDms(token, users, [built.mtdJob])
    const okAny = results.some(r => r.ok)
    await logReport({ report_type: 'b2c new pnl mtd (dm manual)', recipients: results.filter(r => r.ok).map(r => 'slack-dm:' + r.id), status: okAny ? 'sent' : 'failed', error: dmFailureText(results).slice(0, 500) || undefined, triggered_by: me.email })
    return res.status(okAny ? 200 : 502).json({ ok: okAny, results, revenueTo: built.revenueTo })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

async function postB2CReviewCopies(built, hook, approvalLabel) {
  const posted = []
  for (const job of built) {
    const { statement, messages, image } = job // pristine -- this exact array is what gets stored AND what the real channel receives on approval
    const pendingId = await savePendingB2CReport(statement, messages, image)
    const ts = await slackPostReportMessage(hook.token, hook.channel, withApproveButtons(messages[0], pendingId, approvalLabel))
    // The sandbox copy gets the image threaded under the approval message
    // (this is only the preview the approver checks before deciding) --
    // the real send on approval posts it as its own top-level message
    // instead (handleSlackViewSubmission), matching how the on-page
    // manual send already does for the same reason: the image IS the
    // report, not an attachment to one.
    if (image) {
      try {
        const files = [await slackUploadFile(hook.token, {
          filename: image.filename + '.png', buffer: Buffer.from(image.pngBase64, 'base64'), title: image.title || 'Cash Flow statement',
        })]
        if (image.csv) files.push(await slackUploadFile(hook.token, {
          filename: image.filename + '.csv', buffer: Buffer.from(image.csv, 'utf8'), title: 'Cash Flow statement (CSV)',
        }))
        await slackCompleteUpload(hook.token, { files, channel: hook.channel, threadTs: ts })
      } catch (e) { console.error('[b2c daily report] ' + statement + ' image upload (sandbox) failed', e.message) }
    }
    posted.push({ statement, pendingId, ts })
  }
  return posted
}

// ── Slack trigger for the B2C Daily Report (2026-11-26) ─────────────────────────
// Shivam's scheduled routine (it can only post Slack messages as Shivam) sends one of these in
// Shivam's private chat with the Quantum app, once every B2C cell for yesterday is filled:
//   "send b2c daily report"  -> checks, then the Quantum bot posts straight to the approval
//                               destination (#b2c-leverage-core) if every check passes and nothing
//                               went out today; otherwise the review copy goes to #dashboard-testing
//                               and the reasons come back in the chat.
//   "check b2c daily report" -> only runs the checks and replies; posts nothing else.
// A leading "quantum" is allowed. Only the Slack users in app_preferences.b2c_trigger_slack_users
// (default: Shivam) count. Needs the bot event message.im and scope im:history.
const B2C_TRIGGER_SEND = 'send b2c daily report'
const B2C_TRIGGER_CHECK = 'check b2c daily report'
// 29 Dec 2026: the new-format P&L (FYTD / JFM / FY 2026-27) + Cash Flow, always as a review copy.
const B2C_TRIGGER_NEW_PNL = 'send b2c new pnl'
const B2C_TRIGGER_DEFAULT_USERS = ['U08NNBB7FBP'] // Shivam Sharma

function b2cTriggerKind(text) {
  const first = String(text || '').split('\n')[0].toLowerCase().replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim().replace(/^quantum[,:]?\s+/, '')
  if (first.startsWith(B2C_TRIGGER_NEW_PNL)) return 'new_pnl'
  if (first.startsWith(B2C_TRIGGER_SEND)) return 'send'
  if (first.startsWith(B2C_TRIGGER_CHECK)) return 'check'
  return null
}

// Returns true when the event was a B2C trigger (handled or refused), so the caller stops there.
async function handleB2CSlackTrigger(event) {
  if (!event || event.subtype || event.thread_ts) return false
  const kind = b2cTriggerKind(event.text)
  if (!kind) return false
  // Only in a private chat with the app (Slack DM channel ids start with D).
  if (event.channel_type !== 'im' && !String(event.channel || '').startsWith('D')) return false
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) return false
  const cfg = await getReportConfig()
  const testId = findTestChannelId(cfg, 'dashboard-testing')
  const hook = resolveSlackTarget(cfg, testId ? 'test:' + testId : 'test', {})
  const reply = (text) => slackPostBlocks(token, event.channel, text.replace(/[*_]/g, ''), [{ type: 'section', text: { type: 'mrkdwn', text } }], event.ts).catch(() => {})
  if (hook.mode !== 'bot' || !hook.channel) { await reply(':warning: The #dashboard-testing channel is not set up in Quantum, nothing was sent.'); return true }
  let allowed = B2C_TRIGGER_DEFAULT_USERS
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/app_preferences?select=value&key=eq.b2c_trigger_slack_users`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } })
    const v = r.ok ? ((await r.json())[0] || {}).value : null
    if (Array.isArray(v) && v.length) allowed = v.map(String)
  } catch (_) { /* default list */ }
  if (!allowed.includes(String(event.user || ''))) {
    await reply(':no_entry: Only Shivam can trigger the B2C Daily Report from here.')
    return true
  }
  const triggeredBy = 'slack:' + event.user
  if (kind === 'new_pnl') {
    try {
      const r = await sendB2CNewPnlDaily(triggeredBy)
      if (r.alreadySent) await reply(':information_source: The B2C P&L (new format) has already gone out today, so nothing was posted.')
      else if (r.posted) await reply(':white_check_mark: *Posted* the B2C P&L (new format) and Cash Flow to ' + r.destination + ' (through ' + r.cutoff + '). Sheet checks passed.' + (r.mtd ? ' ' + r.mtd : ''))
      else await reply(':warning: *Not posted to ' + r.approvalLabel + '.* ' + r.problems.slice(0, 12).map(x => '\n• ' + x).join('') + '\nThe review copy is in #dashboard-testing: fix the sheet and send the message again, or Approve the copy there if it is right.')
    } catch (e) {
      console.error('[b2c slack trigger] new pnl failed', e)
      await reply(':x: The new-format P&L was not posted: ' + String(e.message || e).slice(0, 300))
      await logReport({ report_type: 'b2c new pnl report (slack trigger)', recipients: [], status: 'failed', error: String(e.message || e).slice(0, 500), triggered_by: triggeredBy })
    }
    return true
  }
  try {
    const data = await fetchB2CDataSafe()
    if (!data || data.configured === false) { await reply(':warning: The B2C sheet is not configured, nothing was sent.'); return true }
    if (kind === 'check') {
      const checks = await runB2CDailyChecks(data, null, null)
      const sent = await b2cDailySentTodayIST().catch(() => null)
      await reply(checks.ok
        ? ':white_check_mark: *All checks passed* for ' + checks.daysChecked + ' days, through ' + checks.cutoff + '.' + (sent ? ' The report has already gone out today.' : ' Nothing was sent.')
        : ':warning: *Checks failed* (through ' + checks.cutoff + '):\n' + checks.problems.slice(0, 12).map(x => '• ' + x).join('\n') + '\nNothing was sent.')
      return true
    }
    const built = await buildB2CDailyMessages(data, cfg, null, null)
    const r = await tryB2CDirectPost({ data, cfg, built, throughDate: null, dailyVersionId: null, sandboxHook: hook, triggeredBy })
    if (r.posted) { await reply(':white_check_mark: *Posted* the B2C Daily P&L and Cash Flow to ' + r.destination + ' (through ' + r.checks.cutoff + '). All ' + r.checks.daysChecked + ' days passed the checks.'); return true }
    if (r.alreadySent) { await reply(':information_source: The B2C Daily Report has already gone out today, so nothing was posted.'); return true }
    const approvalLabel = b2cDailyApprovalLabel(cfg)
    await postB2CReviewCopies(built, hook, approvalLabel)
    const problems = r.problems || []
    await reply(':warning: *Not posted to ' + approvalLabel + '.* The sheet failed these checks:\n' + problems.slice(0, 12).map(x => '• ' + x).join('\n') + (problems.length > 12 ? '\n• ...and ' + (problems.length - 12) + ' more' : '') + '\nThe review copy is in #dashboard-testing: fix the sheet and send the message again, or Approve the copy there if it is right.')
    await logReport({ report_type: 'b2c daily report (direct held)', recipients: ['slack:' + hook.label], status: 'failed', error: problems.join(' | ').slice(0, 500), triggered_by: triggeredBy })
    await logReport({ report_type: 'b2c daily report (sandbox)', recipients: ['slack:' + hook.label], status: 'sent', triggered_by: triggeredBy })
  } catch (e) {
    console.error('[b2c slack trigger] failed', e)
    await reply(':x: Something went wrong, nothing may have been sent: ' + String(e.message || e).slice(0, 300))
    await logReport({ report_type: 'b2c daily report (slack trigger)', recipients: [], status: 'failed', error: String(e.message || e).slice(0, 500), triggered_by: triggeredBy })
  }
  return true
}

function findTestChannelId(cfg, wantedName) {
  const list = Array.isArray(cfg.slack_test_channels) ? cfg.slack_test_channels : []
  const hit = list.find(c => c && c.id && String(c.name || '').toLowerCase() === wantedName.toLowerCase())
  return hit ? hit.id : null
}

async function savePendingB2CReport(statement, messages, image) {
  const post = async (body) => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/b2c_pending_reports`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json', Prefer: 'return=representation',
      },
      body: JSON.stringify(body),
    })
    const rows = await r.json().catch(() => [])
    return { ok: r.ok, row: rows[0] }
  }
  const base = { statement, messages, status: 'pending' }
  if (image) {
    // supabase/sql/b2c_pending_reports_add_image.sql may not have been run
    // yet -- an unknown column fails the WHOLE insert (not just the extra
    // fields), so a failed attempt retries without them rather than losing
    // the report entirely. Once the migration is run this branch never
    // fires again.
    const withImage = await post({ ...base, image_png_base64: image.pngBase64, image_csv: image.csv, image_filename: image.filename })
    if (withImage.ok && withImage.row) return withImage.row.id
    console.error('[b2c daily report] pending insert with image failed, retrying without it -- has b2c_pending_reports_add_image.sql been run?')
  }
  const { ok, row } = await post(base)
  if (!ok || !row) throw new Error('Could not save the pending report (has supabase/sql/b2c_pending_reports_setup.sql been run?)')
  return row.id
}

// The ONE place that decides where the Approve button actually goes -- both
// the button's own LABEL (below) and handleSlackBlockAction's real send call
// this, so the two can never disagree about the destination the way the
// button's old hardcoded '#b2c-leverage-core' text did (it was written before
// this became configurable, and never updated -- the button said one thing
// and the code did another). Was test-channel-only; now also allows the real,
// guarded b2c_core channel (by explicit request, once the pipeline was proven
// working) -- still refuses any OTHER channel (ceo/internal/anything else),
// even if the stored preference were edited directly to something else.
function resolveApprovalDestination(cfg) {
  const configured = cfg.b2c_approve_destination || 'test'
  const fam = normaliseTarget(configured).family
  return (fam === 'test' || fam === 'b2c_core') ? configured : 'test'
}

function approvalDestinationLabel(hook) {
  return hook.isTest ? '#' + hook.label : channelHandle(hook.key)
}

// Optional allowlist for who can click Approve/Disapprove at all -- unset
// means anyone who can see the sandbox channel can.
function slackApproverAllowlist() {
  return String(process.env.SLACK_APPROVER_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean)
}

// Applied only to the SANDBOX copy of the message -- the pristine, button-free
// version is what's stored and what actually gets posted to the real channel
// on approval, so #b2c-leverage-core never shows a stale, already-used button.
// Disapprove needs no lock -- flagging an issue isn't the sensitive action,
// only pushing the report onward is.
function withApproveButtons(message, pendingId, destLabel) {
  const blocks = Array.isArray(message.blocks) ? message.blocks.slice() : []
  blocks.push({
    type: 'actions',
    block_id: 'b2c_approve_' + pendingId,
    elements: [
      {
        type: 'button', action_id: 'approve_b2c_report', style: 'primary',
        text: { type: 'plain_text', text: 'Approve → ' + destLabel, emoji: true },
        value: String(pendingId),
      },
      {
        type: 'button', action_id: 'disapprove_b2c_report', style: 'danger',
        text: { type: 'plain_text', text: 'Disapprove', emoji: true },
        value: String(pendingId),
      },
    ],
  })
  return { ...message, blocks }
}

async function slackOpenView(token, triggerId, view) {
  const res = await fetch('https://slack.com/api/views.open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ trigger_id: triggerId, view }),
  })
  const d = await res.json().catch(() => ({}))
  if (!d.ok) throw new Error('Slack views.open: ' + (d.error || 'rejected'))
  return d.view
}

// A DM by Slack member id, not by email -- users.lookupByEmail needs a
// users:read.email scope this app's bot token doesn't have, and adding it
// would need a Reinstall to Workspace. Posting chat.postMessage straight at
// a user id opens (or reuses) the DM with them, no extra scope required.
async function slackSendDM(token, userId, text) {
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ channel: userId, text }),
  })
  const d = await res.json().catch(() => ({}))
  if (!d.ok) throw new Error('Slack DM: ' + (d.error || 'rejected'))
  return d.ts
}

// Builds the exact P&L + Cash Flow messages (and, for Cash Flow, the
// server-rendered image) a Daily Report send would use -- pure, no Slack
// posting and no Supabase writes, so both the real send (handleB2CDailyReport)
// and the preview-only endpoint (handleB2CDailyPreview) build from ONE place
// and can never show the approver something different from what actually
// ships.
async function buildB2CDailyMessages(data, cfg, throughDate, dailyVersionId) {
  // dailyVersionId = an id from B2C_DAILY_REPORT_VERSIONS chosen in the Daily
  // Report popover. Unknown or missing (the scheduled run sends none) falls
  // back to the version marked scheduled.
  const dv = B2C_DAILY_REPORT_VERSIONS.find(v => v.id === dailyVersionId) || B2C_DAILY_REPORT_VERSIONS.find(v => v.scheduled) || B2C_DAILY_REPORT_VERSIONS[0]
  const pnlId = dv.pnlId
  const cfId = dv.cashflowId
  const jobs = [
    { statement: 'pnl', version: B2C_FULL_TABLE_VERSIONS.find(v => v.id === pnlId) || B2C_FULL_TABLE_VERSIONS[0], buildCtx: () => buildB2CServerContext(data.pnl && data.pnl.days || [], 'pnl', throughDate) },
    { statement: 'cashflow', version: B2C_CASHFLOW_TABLE_VERSIONS.find(v => v.id === cfId) || B2C_CASHFLOW_TABLE_VERSIONS[0], buildCtx: () => ({ cfStatement: data.cashflowStatement, cfStatementV2: data.cashflowStatementV2 }) },
  ]
  const built = []
  for (const job of jobs) {
    const ctx = job.buildCtx()
    if (cfg.b2c_rev_vs_cashflow_note) ctx.revVsCashflowNote = cfg.b2c_rev_vs_cashflow_note
    const messages = job.version.build(ctx)
    let image = null
    if (job.statement === 'cashflow') {
      try {
        // Image only -- no CSV alongside it (requested removed, 2026-09-12).
        // csv stays null rather than deleting the field: savePendingB2CReport
        // / the upload steps below already only attach it when truthy.
        const { renderCashflowStatementPng } = await import('../lib/cashflowStatementImage.mjs')
        // The Daily Report posts the V2 statement (MTD / H2 / YTD / H1); the
        // image draws the same data as the table above it.
        const cf = cfId === 'b2c_cashflow_v2' ? (data.cashflowStatementV2 || data.cashflowStatement) : data.cashflowStatement
        const pngBuf = renderCashflowStatementPng(cf)
        image = {
          pngBase64: pngBuf.toString('base64'),
          csv: null,
          filename: 'ceo-b2c-cashflow-' + new Date().toISOString().slice(0, 10),
        }
      } catch (e) { console.error('[b2c daily report] cashflow image render failed', e.message) }
    }
    built.push({ statement: job.statement, messages, image })
  }
  return built
}

// B2C P&L, new format (29 Dec 2026, Akshay Chaturvedi's ask): a SEPARATE report from the Daily
// Report, which keeps going as before. Two jobs: the new-format P&L (native table, picture in its
// thread, built by lib/b2cNewPnlReport.mjs from the B2C workbook's 'New P&L' tab) and the same
// Cash Flow job the Daily Report sends. Pure build, no posting.
async function buildB2CNewPnlJobs(data, cfg) {
  const { fetchB2CNewPnlCsv } = await import('./crm-leads.js')
  const { buildNewPnlJob } = await import('../lib/b2cNewPnlReport.mjs')
  const src = await fetchB2CNewPnlCsv()
  if (!src.configured) throw new Error('B2C sheet is not configured -- set it in Settings > Data.')
  const onImageError = e => console.error('[b2c new pnl] image render failed', e.message)
  const { revenueTo, hasMtd, job } = buildNewPnlJob(src, { onImageError })
  // 31 Dec 2026: the MTD version, only by DM (b2c_mtd_dm_users); null until the tab has MTD columns.
  const mtdJob = hasMtd ? buildNewPnlJob(src, { withMtd: true, onImageError }).job : null
  const daily = await buildB2CDailyMessages(data, cfg, null, null)
  const cashflow = daily.find(j => j.statement === 'cashflow')
  // statement 'cashflow_new' so its Approve goes to the channel, never to the Daily Report DMs.
  return { revenueTo, mtdJob, jobs: cashflow ? [job, { ...cashflow, statement: 'cashflow_new' }] : [job] }
}

// 31 Dec 2026: DMs the MTD version (MTD | FYTD | JFM | FY, table + picture in its thread) to the
// people in b2c_mtd_dm_users. Called right after the new-format report reaches #b2c-leverage-core
// (direct send or Approve + PIN). Returns a short line for the audit message, or '' when not set up.
const MTD_DM_LOG_TYPES = ['b2c new pnl mtd (dm)', 'b2c new pnl mtd (dm approved)', 'b2c new pnl mtd (dm manual)']
// Who already got the MTD version today (IST), from report_logs.
async function b2cMtdSentTodayIds() {
  const istMidnight = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) + 'T00:00:00+05:30').toISOString()
  const list = MTD_DM_LOG_TYPES.map(t => '"' + t + '"').join(',')
  const r = await fetch(`${SUPABASE_URL}/rest/v1/report_logs?select=recipients&status=eq.sent&sent_at=gte.${encodeURIComponent(istMidnight)}&report_type=in.(${encodeURIComponent(list)})`, {
    headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
  })
  if (!r.ok) throw new Error('could not read report_logs (' + r.status + ')')
  return sentDmIdsFromLogs(await r.json().catch(() => []))
}

async function sendB2CMtdDms(token, cfg, mtdJob, triggeredBy, logSuffix) {
  const all = parseDmUsers(cfg.b2c_mtd_dm_users)
  if (!all.length) return ''
  if (!mtdJob) return ' MTD version not sent: the New P&L tab has no MTD columns.'
  // Once a day per person: skip anyone who already got it today (a manual or earlier send).
  const users = remainingDmUsers(all, await b2cMtdSentTodayIds())
  if (!users.length) return ' MTD version already sent today to ' + dmLabel(all) + ', not sent again.'
  const results = await postB2CJobsToDms(token, users, [mtdJob])
  const failures = dmFailureText(results)
  const delivered = results.filter(r => r.ok)
  await logReport({ report_type: 'b2c new pnl mtd (dm' + (logSuffix || '') + ')', recipients: delivered.map(r => 'slack-dm:' + r.id), status: delivered.length ? 'sent' : 'failed', error: failures ? failures.slice(0, 500) : undefined, triggered_by: triggeredBy })
  const skipped = all.length - users.length
  return ' MTD version sent by ' + dmLabel(users) + '.' + (skipped ? ' (' + skipped + ' already had it today.)' : '') + (failures ? ' Not delivered: ' + failures : '')
}

// Posts the new-format P&L + Cash Flow as review copies in #dashboard-testing, each with
// Approve / Disapprove; Approve asks for the CEO PIN and then posts to #b2c-leverage-core, same
// as the Daily Report. Never posts straight to the real channel.
async function postB2CNewPnlReview(triggeredBy) {
  const data = await fetchB2CDataSafe()
  if (!data || data.configured === false) throw new Error('B2C sheet is not configured -- set it in Settings > Data.')
  const cfg = await getReportConfig()
  const testId = findTestChannelId(cfg, 'dashboard-testing')
  const hook = resolveSlackTarget(cfg, testId ? 'test:' + testId : 'test', {})
  if (hook.mode !== 'bot' || !hook.channel) throw new Error(hook.missing || 'The #dashboard-testing sandbox channel is not configured.')
  const approvalHook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), {})
  const approvalLabel = approvalHook.mode === 'bot' && (approvalHook.channel || approvalHook.guarded) ? approvalDestinationLabel(approvalHook) : '(destination not configured)'
  const built = await buildB2CNewPnlJobs(data, cfg)
  const posted = await postB2CReviewCopies(built.jobs, hook, approvalLabel)
  await logReport({ report_type: 'b2c new pnl report (sandbox)', recipients: ['slack:' + hook.label], status: 'sent', triggered_by: triggeredBy })
  return { posted, revenueTo: built.revenueTo, approvalLabel }
}

// 30 Dec 2026: the daily automation's 'send b2c new pnl' posts the new-format P&L + Cash Flow
// straight to the approval channel (#b2c-leverage-core), once a day, when the Daily Report's
// sheet checks pass and the New P&L tab runs to the same day. Otherwise it falls back to the
// review copy in #dashboard-testing (Approve + PIN) with the reasons listed.
const NEW_PNL_SENT_TYPES = ['b2c new pnl report (direct)', 'b2c pnl_new report (approved)']
async function sendB2CNewPnlDaily(triggeredBy) {
  if (await b2cDailySentTodayIST(NEW_PNL_SENT_TYPES)) return { alreadySent: true }
  const data = await fetchB2CDataSafe()
  if (!data || data.configured === false) throw new Error('B2C sheet is not configured -- set it in Settings > Data.')
  const cfg = await getReportConfig()
  const testId = findTestChannelId(cfg, 'dashboard-testing')
  const hook = resolveSlackTarget(cfg, testId ? 'test:' + testId : 'test', {})
  if (hook.mode !== 'bot' || !hook.channel) throw new Error(hook.missing || 'The #dashboard-testing sandbox channel is not configured.')
  const built = await buildB2CNewPnlJobs(data, cfg)
  const dvId = (B2C_DAILY_REPORT_VERSIONS.find(v => v.scheduled) || B2C_DAILY_REPORT_VERSIONS[0]).id
  const checks = await runB2CDailyChecks(data, null, dvId).catch(e => ({ ok: false, problems: ['Checks could not run: ' + e.message] }))
  const problems = newPnlDirectProblems(checks, built.revenueTo)
  const realHook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), { allowGuarded: true })
  if (!problems.length && !(realHook.mode === 'bot' && realHook.channel)) problems.push('The approval channel is not configured.')
  if (problems.length) {
    const approvalHook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), {})
    const approvalLabel = approvalHook.mode === 'bot' && (approvalHook.channel || approvalHook.guarded) ? approvalDestinationLabel(approvalHook) : '(destination not configured)'
    await postB2CReviewCopies(built.jobs, hook, approvalLabel)
    await logReport({ report_type: 'b2c new pnl report (direct held)', recipients: ['slack:' + hook.label], status: 'failed', error: problems.join(' | ').slice(0, 500), triggered_by: triggeredBy })
    return { held: true, problems, approvalLabel, revenueTo: built.revenueTo }
  }
  for (const job of built.jobs) {
    let parentTs = null
    for (const m of job.messages) { const t = await slackPostReportMessage(realHook.token, realHook.channel, m); if (!parentTs) parentTs = t }
    if (job.image && job.image.pngBase64) {
      try {
        const files = [await slackUploadFile(realHook.token, {
          filename: job.image.filename + '.png', buffer: Buffer.from(job.image.pngBase64, 'base64'), title: job.image.title || b2cImageTitle(job.statement),
        })]
        await slackCompleteUpload(realHook.token, { files, channel: realHook.channel, threadTs: parentTs || undefined })
      } catch (e) { console.error('[b2c new pnl] picture upload (direct) failed', e.message) }
    }
  }
  const destination = approvalDestinationLabel(realHook)
  await logReport({ report_type: 'b2c new pnl report (direct)', recipients: ['slack:' + (realHook.label || '?')], status: 'sent', triggered_by: triggeredBy })
  const mtdLine = await sendB2CMtdDms(realHook.token, cfg, built.mtdJob, triggeredBy).catch(e => ' MTD version failed: ' + e.message)
  await slackPostBlocks(hook.token, hook.channel, 'B2C P&L (new format) posted directly', [
    { type: 'section', text: { type: 'mrkdwn', text: ':white_check_mark: *B2C P&L (new format) and Cash Flow posted directly to ' + destination + '* (through ' + checks.cutoff + '). Sheet checks passed.' + mtdLine } },
  ]).catch(() => {})
  return { posted: true, destination, revenueTo: built.revenueTo, cutoff: checks.cutoff, mtd: mtdLine.trim() }
}

// 2 Jan 2027: one-time month-close post of the new format straight to #b2c-leverage-core, admin only.
// POST { type: 'b2c_new_pnl_channel_once', part: 'pnl' | 'cashflow', withMtd, throughDate, dryRun, includeImage }.
// Same sheet checks as the daily send (through throughDate); no MTD DMs, no once-a-day guard.
async function handleB2CNewPnlChannelOnce(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  const { pickOnceJob, onceProblems } = await import('../lib/b2cNewPnlReport.mjs')
  const body = req.body || {}
  const part = body.part
  const throughDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.throughDate || '')) ? body.throughDate : null
  if (part !== 'pnl' && part !== 'cashflow') return res.status(400).json({ error: "part must be 'pnl' or 'cashflow'" })
  try {
    const data = await fetchB2CDataSafe()
    if (!data || data.configured === false) return res.status(500).json({ error: 'B2C sheet is not configured -- set it in Settings > Data.' })
    const cfg = await getReportConfig()
    const built = await buildB2CNewPnlJobs(data, cfg)
    const job = pickOnceJob(built, part, body.withMtd === true)
    if (!job) return res.status(409).json({ error: part === 'pnl' ? 'The New P&L tab has no MTD columns.' : 'No Cash Flow job was built.' })
    const dvId = (B2C_DAILY_REPORT_VERSIONS.find(v => v.scheduled) || B2C_DAILY_REPORT_VERSIONS[0]).id
    const checks = await runB2CDailyChecks(data, throughDate, dvId).catch(e => ({ ok: false, problems: ['Checks could not run: ' + e.message] }))
    const problems = onceProblems(checks, built.revenueTo, part)
    const realHook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), { allowGuarded: true })
    if (!(realHook.mode === 'bot' && realHook.channel)) problems.push('The approval channel is not configured.')
    if (body.dryRun === true) {
      return res.status(200).json({ ok: !problems.length, dryRun: true, part, statement: job.statement, revenueTo: built.revenueTo, cutoff: checks.cutoff, problems,
        destination: realHook.channel ? approvalDestinationLabel(realHook) : null, messages: job.messages,
        imagePng: body.includeImage && job.image ? job.image.pngBase64 : undefined })
    }
    if (problems.length) return res.status(409).json({ ok: false, problems, revenueTo: built.revenueTo, cutoff: checks.cutoff })
    let parentTs = null
    for (const m of job.messages) { const t = await slackPostReportMessage(realHook.token, realHook.channel, m); if (!parentTs) parentTs = t }
    let imageError = null
    if (job.image && job.image.pngBase64) {
      try {
        const files = [await slackUploadFile(realHook.token, {
          filename: job.image.filename + '.png', buffer: Buffer.from(job.image.pngBase64, 'base64'), title: job.image.title || b2cImageTitle(job.statement),
        })]
        await slackCompleteUpload(realHook.token, { files, channel: realHook.channel, threadTs: parentTs || undefined })
      } catch (e) { imageError = e.message; console.error('[b2c new pnl once] picture upload failed', e.message) }
    }
    await logReport({ report_type: 'b2c new pnl ' + part + ' (manual channel)', recipients: ['slack:' + (realHook.label || '?')], status: 'sent', error: imageError ? ('picture: ' + imageError).slice(0, 500) : undefined, triggered_by: me.email })
    return res.status(200).json({ ok: true, posted: true, part, statement: job.statement, destination: approvalDestinationLabel(realHook), ts: parentTs, revenueTo: built.revenueTo, cutoff: checks.cutoff, imageError })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

// POST { type: 'b2c_new_pnl_report' } posts the review copies; { dryRun: true } only builds them
// ({ includeImage: true } also returns the picture as base64, to check it before posting).
async function handleB2CNewPnlReport(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (!canAccessDashboard(me.role, 'ceo_b2c_pnl') || !canAccessDashboard(me.role, 'ceo_b2c_cashflow')) {
    return res.status(403).json({ error: 'Forbidden -- this report needs access to both Daily P&L and Cash Flow.' })
  }
  try {
    if (req.body && req.body.dryRun === true) {
      const data = await fetchB2CDataSafe()
      if (!data || data.configured === false) return res.status(500).json({ error: 'B2C sheet is not configured -- set it in Settings > Data.' })
      const built = await buildB2CNewPnlJobs(data, await getReportConfig())
      return res.status(200).json({
        ok: true, dryRun: true, revenueTo: built.revenueTo,
        jobs: built.jobs.map(j => ({
          statement: j.statement, messages: j.messages,
          imageTitle: j.image ? (j.image.title || 'Cash Flow statement') : null,
          imagePng: req.body.includeImage && j.image ? j.image.pngBase64 : undefined,
        })),
      })
    }
    const r = await postB2CNewPnlReview(me.email)
    return res.status(200).json({ ok: true, ...r })
  } catch (e) {
    await logReport({ report_type: 'b2c new pnl report (sandbox)', recipients: [], status: 'failed', error: String(e.message || e).slice(0, 500), triggered_by: me.email })
    return res.status(500).json({ error: e.message })
  }
}

// Preview-only: anyone with real access to BOTH B2C pages looking at the
// Daily Report popover before committing to a send (this report always
// bundles P&L + Cash Flow together, so partial access to just one page
// isn't enough -- see the identical reasoning on handleB2CDailyReport
// below). Builds the identical jobs buildB2CDailyMessages gives the real
// send -- same data, same image -- but never touches Slack or
// b2c_pending_reports. Session-gated only (no cron path -- nothing
// automated ever needs a preview of itself).
//
// NOT admin-only anymore (was, until 2026-09-28) -- this used to hard-block
// any signed-in non-admin with a misleading "Not signed in" 401, even a
// viewer explicitly granted both ceo_b2c_pnl/ceo_b2c_cashflow. Safe to open
// up: this call only ever posts a REVIEW copy to the #dashboard-testing
// sandbox with Approve/Disapprove buttons -- it never reaches the real
// guarded #b2c-leverage-core channel itself. That channel is only ever
// reached later, inside Slack, when someone clicks Approve and a Slack
// modal asks for the real CEO PIN (verifyCeoPin, in
// handleSlackViewSubmission) -- completely unaffected by who kicked off
// this preview/sandbox-send step. Matches the same "role doesn't gate, the
// PIN does" principle already applied to the generic Send to Slack panel's
// guarded destinations (see handleSlackReport, commit 883cc9d) -- this is
// that same fix reaching a second, separate code path it never touched.
async function handleB2CDailyPreview(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (!canAccessDashboard(me.role, 'ceo_b2c_pnl') || !canAccessDashboard(me.role, 'ceo_b2c_cashflow')) {
    return res.status(403).json({ error: 'Forbidden -- Daily Report needs access to both Daily P&L and Cash Flow.' })
  }

  const throughDate = req.body && typeof req.body.throughDate === 'string' ? req.body.throughDate : null
  try {
    const data = await fetchB2CDataSafe()
    if (!data || data.configured === false) {
      return res.status(500).json({ error: 'B2C sheet is not configured -- set it in Settings > Data.' })
    }
    const cfg = await getReportConfig()
    const built = await buildB2CDailyMessages(data, cfg, throughDate, req.body && req.body.dailyVersion)
    const checks = await runB2CDailyChecks(data, throughDate, req.body && req.body.dailyVersion).catch(e => ({ ok: false, problems: ['Checks could not run: ' + e.message] }))
    return res.status(200).json({ ok: true, jobs: built, checks, mode: cfg.b2c_daily_mode === 'direct' ? 'direct' : 'review' })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

async function handleB2CDailyReport(req, res) {
  // Vercel's own cron feature sends Authorization: Bearer $CRON_SECRET
  // automatically once CRON_SECRET is set on the project -- the same secret
  // the GitHub Actions crons already send as x-cron-secret, just delivered a
  // different way depending on which scheduler is calling. Both are accepted
  // so this endpoint doesn't care which one triggers it.
  const bearer = req.headers.authorization || ''
  const isVercelCron = !!process.env.CRON_SECRET && bearer === 'Bearer ' + process.env.CRON_SECRET
  const isManualCron = !!process.env.CRON_SECRET && req.headers['x-cron-secret'] === process.env.CRON_SECRET
  // NOT admin-only anymore (was, until 2026-09-28) -- see the matching
  // comment on handleB2CDailyPreview above for the full reasoning: this call
  // still only ever posts a review copy to the #dashboard-testing sandbox,
  // never straight to the real guarded #b2c-leverage-core channel, so
  // gating it on role rather than real page access was blocking a
  // genuinely-granted viewer for no actual security benefit -- the PIN gate
  // that matters lives downstream, in Slack's own Approve flow.
  let triggeredBy = 'cron'
  if (!isVercelCron && !isManualCron) {
    const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
    const me = getSessionUser(req)
    if (!me) return res.status(401).json({ error: 'Not signed in' })
    if (!canAccessDashboard(me.role, 'ceo_b2c_pnl') || !canAccessDashboard(me.role, 'ceo_b2c_cashflow')) {
      return res.status(403).json({ error: 'Forbidden -- Daily Report needs access to both Daily P&L and Cash Flow.' })
    }
    // Real email now that this isn't admin-only -- logging every viewer's
    // real send as a generic 'admin' would be actively misleading once more
    // than admins can trigger this.
    triggeredBy = me.email
  }

  // Optional: an admin picking a specific "send through" date on the B2C
  // dashboard's own Daily Report control, instead of always auto-picking
  // yesterday. buildB2CServerContext ignores anything invalid or later than
  // the real D-1, so a missing/bad value here just falls back to the old
  // always-yesterday behavior -- the scheduled cron call never sends this
  // field at all and is completely unaffected.
  const throughDate = req.body && typeof req.body.throughDate === 'string' ? req.body.throughDate : null

  try {
    const data = await fetchB2CDataSafe()
    if (!data || data.configured === false) {
      return res.status(500).json({ error: 'B2C sheet is not configured -- set it in Settings > Data.' })
    }
    const cfg = await getReportConfig()
    const testId = findTestChannelId(cfg, 'dashboard-testing')
    const hook = resolveSlackTarget(cfg, testId ? 'test:' + testId : 'test', {})
    if (hook.mode !== 'bot' || !hook.channel) {
      return res.status(400).json({ error: hook.missing || 'The #dashboard-testing sandbox channel is not configured.' })
    }
    // The button's label reflects wherever it will ACTUALLY post -- same
    // resolver handleSlackBlockAction uses for the real send, so the two can
    // never drift apart again. Called WITHOUT allowGuarded (this is only a
    // preview message, no PIN has been entered yet) -- so for the real,
    // guarded b2c_core destination, .channel is deliberately left unset by
    // resolveSlackTarget's guarded branch. That's fine for a plain text LABEL
    // though: hook.guarded means "this is a real, known, locked channel",
    // and its name (via channelHandle, a static lookup) needs no live
    // credential to display -- only .guarded||.channel should gate whether a
    // name is shown at all, not .channel alone, or a guarded pick always read
    // as "not configured" even once correctly resolved.
    // 30 Dec 2026: the DMs when b2c_daily_dm_users is set (see b2cDailyApprovalLabel).
    const approvalLabel = b2cDailyApprovalLabel(cfg)

    // Cash Flow (2026-09) no longer builds its ctx from day-level rows at
    // all -- Finance's own 'CF' tab already hands over a finished MTD/YTD
    // statement (api/crm-leads.js's fetchB2CData -> cashflowStatement), so
    // its job just relays that straight into the native-table builder
    // instead of going through buildB2CServerContext/throughDate (which has
    // nothing to act on here -- there is no daily grain to cut off at D-1).
    // buildB2CDailyMessages is the SAME builder handleB2CDailyPreview calls,
    // so a preview shown before sending can never disagree with this.
    const built = await buildB2CDailyMessages(data, cfg, throughDate, req.body && req.body.dailyVersion)

    // Direct delivery (b2c_daily_mode = 'direct', set in the Daily Report popover): the
    // SCHEDULED run posts straight to the approval destination, with no Approve or PIN,
    // but only when every check in lib/b2cDailyChecks.mjs passes. A manual send from the
    // page never posts directly: it always goes to the sandbox for Approve + PIN. If a
    // check fails, the report falls back to the sandbox below with the reasons listed.
    let heldProblems = null
    if ((isVercelCron || isManualCron) && cfg.b2c_daily_mode === 'direct') {
      const r = await tryB2CDirectPost({ data, cfg, built, throughDate, dailyVersionId: req.body && req.body.dailyVersion, sandboxHook: hook, triggeredBy })
      if (r.posted) return res.status(200).json({ ok: true, direct: true, destination: r.destination, checks: r.checks })
      if (r.alreadySent) return res.status(200).json({ ok: true, direct: false, alreadySent: true })
      heldProblems = r.problems
    }

    const posted = await postB2CReviewCopies(built, hook, approvalLabel)
    if (heldProblems) {
      const list = heldProblems.slice(0, 12).map(x => '• ' + x).join('\n') + (heldProblems.length > 12 ? '\n• ...and ' + (heldProblems.length - 12) + ' more' : '')
      await slackPostReportMessage(hook.token, hook.channel, {
        text: 'B2C Daily Report held for review',
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: ':warning: *Not posted to ' + approvalLabel + ' automatically.* The sheet failed these checks:\n' + list + '\nFix the sheet, then press Daily Report > Send report now, or Approve the copy above if it is right.' } }],
      }).catch(() => {})
      await logReport({ report_type: 'b2c daily report (direct held)', recipients: ['slack:' + hook.label], status: 'failed', error: heldProblems.join(' | ').slice(0, 500), triggered_by: triggeredBy })
    }
    await logReport({ report_type: 'b2c daily report (sandbox)', recipients: ['slack:' + hook.label], status: 'sent', triggered_by: triggeredBy })
    return res.status(200).json({ ok: true, posted, held: heldProblems || undefined })
  } catch (e) {
    await logReport({ report_type: 'b2c daily report (sandbox)', recipients: [], status: 'failed', error: e.message, triggered_by: 'cron' })
    return res.status(500).json({ error: e.message })
  }
}

// Reads the pending row back (a plain SELECT -- distinct from claim()'s
// atomic conditional PATCH used at submission time) purely to show the
// approver what they're actually approving before they type a PIN.
async function fetchPendingRow(pendingId) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/b2c_pending_reports?id=eq.${encodeURIComponent(pendingId)}&select=*`, {
    headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
  })
  const rows = await r.json().catch(() => [])
  return rows[0] || null
}

// Pulls the bold rows (Total Revenue/Total Cost/EBITDA for P&L, or Total Cash
// Inflow/Outflow/Net for Cash Flow) out of the native table already built for
// this row's message -- table/strongRows already exist on the message purely
// for the Quantum in-app preview (see b2cReport.js), reused here so the modal
// shows real numbers instead of a bare "approve this?".
function buildReportSummary(row) {
  const isNew = row.statement === 'pnl_new'
  const label = String(row.statement).startsWith('cashflow') ? 'Cash Flow' : (isNew ? 'P&L (new format)' : 'P&L')
  const msg = (row.messages || [])[0] || {}
  const throughMatch = /Through (\d{4}-\d{2}-\d{2})/.exec(msg.text || '')
  const through = throughMatch ? throughMatch[1] : null
  const table = msg.table || {}
  const rows = Array.isArray(table.rows) ? table.rows : []
  const strong = Array.isArray(table.strongRows) ? table.strongRows : []
  const headline = strong.map(i => {
    const r = rows[i]
    // The new-format P&L has FYTD in column 1 (column 2 is its % of revenue).
    return r ? { name: r[0], mtd: isNew ? r[1] : r[2], col: isNew ? 'FYTD' : 'MTD' } : null
  }).filter(Boolean)
  return { label, through, headline }
}

function summaryBlocks(summary) {
  if (!summary) return []
  const blocks = [{
    type: 'section',
    text: { type: 'mrkdwn', text: '*B2C - ' + summary.label + '*' + (summary.through ? '  ·  through ' + summary.through : '') },
  }]
  if (summary.headline.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: summary.headline.map(h => '*' + h.name + ' (' + (h.col || 'MTD') + '):* ' + h.mtd).join('\n') },
    })
  }
  blocks.push({ type: 'divider' })
  return blocks
}

// Slack Interactivity block_actions handler -- Approve/Disapprove button
// clicks. Neither button acts immediately: Approve opens a modal asking for
// the CEO PIN (the same one that already gates the real Send-to-Slack
// panel), Disapprove opens a modal asking what's wrong. The actual work
// happens in handleSlackViewSubmission once one of those is submitted.
// private_metadata carries just enough (pendingId + the original message's
// channel/ts) to claim the row and update that same message afterward.
async function handleSlackBlockAction(payload) {
  const action = (payload.actions || [])[0]
  if (!action) return
  const token = process.env.SLACK_BOT_TOKEN
  const pendingId = action.value
  const meta = JSON.stringify({
    pendingId,
    channel: payload.channel && payload.channel.id,
    ts: payload.message && payload.message.ts,
  })

  // Optional allowlist -- unset means anyone who can see the sandbox channel
  // (and therefore click a button at all) can approve or disapprove.
  const allowedIds = slackApproverAllowlist()
  if (allowedIds.length && !allowedIds.includes(payload.user && payload.user.id)) {
    // No modal to show an error in yet at this point (trigger_id is only good
    // for opening one), so this is silently ignored for an unauthorized click
    // -- acceptable since the allowlist is an optional extra, not the main gate.
    return
  }

  // trigger_id is only valid for a few seconds, so the row (and, for Approve,
  // the config needed to name the real destination) are fetched in parallel
  // rather than one after another. A missing row just degrades to no summary
  // context in the modal -- never blocks the approve/disapprove flow itself.
  const [row, cfg] = await Promise.all([
    fetchPendingRow(pendingId),
    action.action_id === 'approve_b2c_report' ? getReportConfig() : Promise.resolve(null),
  ])
  const summary = row ? buildReportSummary(row) : null
  const summaryHead = summaryBlocks(summary)

  if (action.action_id === 'approve_b2c_report') {
    // allowGuarded:true here is safe -- resolveSlackTarget only returns metadata
    // (channel/label), it never posts anything by itself. Reaching the real
    // channel still needs the PIN, same as every other approval.
    const hook = cfg ? resolveSlackTarget(cfg, resolveApprovalDestination(cfg), { allowGuarded: true }) : null
    const destLabel = hook && hook.mode === 'bot' && hook.channel ? approvalDestinationLabel(hook) : '(destination not configured)'

    await slackOpenView(token, payload.trigger_id, {
      type: 'modal',
      callback_id: 'b2c_approve_pin_modal',
      private_metadata: meta,
      title: { type: 'plain_text', text: 'Approve report' },
      submit: { type: 'plain_text', text: 'Confirm' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        ...summaryHead,
        { type: 'context', elements: [{ type: 'mrkdwn', text: 'This will post to *' + destLabel + '*.' }] },
        {
          type: 'input', block_id: 'pin_block',
          label: { type: 'plain_text', text: 'PIN' },
          element: { type: 'plain_text_input', action_id: 'pin_input' },
        },
        {
          type: 'input', block_id: 'note_block', optional: true,
          label: { type: 'plain_text', text: 'Any notes? (optional)' },
          element: { type: 'plain_text_input', action_id: 'note_input', multiline: true },
        },
      ],
    }).catch(e => console.error('Slack views.open (approve) failed:', e))
    return
  }

  if (action.action_id === 'disapprove_b2c_report') {
    await slackOpenView(token, payload.trigger_id, {
      type: 'modal',
      callback_id: 'b2c_disapprove_modal',
      private_metadata: meta,
      title: { type: 'plain_text', text: 'Disapprove report' },
      submit: { type: 'plain_text', text: 'Send' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        ...summaryHead,
        {
          type: 'input', block_id: 'reason_category_block', optional: true,
          label: { type: 'plain_text', text: 'What kind of issue?' },
          element: {
            type: 'static_select', action_id: 'reason_category_input',
            options: [
              { text: { type: 'plain_text', text: 'Wrong numbers' }, value: 'Wrong numbers' },
              { text: { type: 'plain_text', text: 'Wrong period' }, value: 'Wrong period' },
              { text: { type: 'plain_text', text: 'Formatting issue' }, value: 'Formatting issue' },
              { text: { type: 'plain_text', text: 'Other' }, value: 'Other' },
            ],
          },
        },
        {
          type: 'input', block_id: 'reason_block',
          label: { type: 'plain_text', text: "What's incorrect?" },
          element: { type: 'plain_text_input', action_id: 'reason_input', multiline: true },
        },
      ],
    }).catch(e => console.error('Slack views.open (disapprove) failed:', e))
    return
  }
}

function modalFieldValue(view, blockId, actionId) {
  const v = view.state && view.state.values && view.state.values[blockId] && view.state.values[blockId][actionId]
  return (v && v.value) || ''
}

// static_select's answer lives at .selected_option.value, not .value like a
// plain_text_input -- a separate reader rather than overloading modalFieldValue.
function modalSelectValue(view, blockId, actionId) {
  const v = view.state && view.state.values && view.state.values[blockId] && view.state.values[blockId][actionId]
  return (v && v.selected_option && v.selected_option.value) || ''
}

// The modal's Confirm/Send button -- PIN verified or reason collected here,
// after the button click above already opened the right one.
async function handleSlackViewSubmission(payload) {
  const view = payload.view || {}
  let meta = {}
  try { meta = JSON.parse(view.private_metadata || '{}') } catch { meta = {} }
  const pendingId = meta.pendingId
  const actor = (payload.user && (payload.user.username || payload.user.name)) || 'someone'
  const token = process.env.SLACK_BOT_TOKEN

  async function claim(fields) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/b2c_pending_reports?id=eq.${encodeURIComponent(pendingId)}&status=eq.pending`, {
      method: 'PATCH',
      headers: {
        apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json', Prefer: 'return=representation',
      },
      body: JSON.stringify(fields),
    })
    const rows = await r.json().catch(() => [])
    return rows[0] || null
  }

  if (view.callback_id === 'b2c_approve_pin_modal') {
    const pin = modalFieldValue(view, 'pin_block', 'pin_input')
    const note = modalFieldValue(view, 'note_block', 'note_input').trim()

    // Resolved once, up front, and reused all the way through -- this is also
    // where allowGuarded:true actually gets exercised (the button-click step
    // only used it to preview the label; THIS is the step that really posts).
    const cfg = await getReportConfig()
    const hook = resolveSlackTarget(cfg, resolveApprovalDestination(cfg), { allowGuarded: true })

    const chk = await verifyCeoPin(pin, actor)
    if (!chk.ok) {
      let msg = chk.message
      // Only 'wrong' carries a meaningful remaining-tries count -- 'locked'
      // already states its own cooldown, and 'no_pin'/'tampered' have none.
      if (chk.code === 'wrong' && chk.failsLeft != null) {
        msg += ' (' + chk.failsLeft + (chk.failsLeft === 1 ? ' try' : ' tries') + ' left)'
      }
      return { response_action: 'errors', errors: { pin_block: msg } }
    }

    // Atomic claim: only proceeds if the row was still 'pending' -- guards
    // against a slow ack retry or a second click posting the report twice.
    // approve_note is only sent when there's actually a note, so an approval
    // with no note keeps working even before supabase/sql/
    // b2c_pending_reports_add_approve_note.sql has been run (an unknown
    // column in the PATCH body would otherwise fail the whole claim).
    const patch = { status: 'approved', approved_by: actor, approved_at: new Date().toISOString() }
    if (note) patch.approve_note = note
    const row = await claim(patch)
    if (!row) {
      if (meta.channel && meta.ts) {
        await slackUpdateBlocks(token, meta.channel, meta.ts, 'Already handled', [
          { type: 'section', text: { type: 'mrkdwn', text: 'Already handled.' } },
        ]).catch(() => {})
      }
      return { response_action: 'clear' }
    }

    const logType = 'b2c ' + row.statement + ' report (approved)'
    // Slack wants the answer to Confirm within 3 seconds, but posting the table and uploading the picture
    // takes longer. So the PIN check and the claim above stay before the answer, and the posting runs
    // afterwards (kept alive by waitUntil in the dispatcher). The claim already blocks double posting.
    const dmUsers = parseDmUsers(cfg.b2c_daily_dm_users)
    const after = async () => {
      try {
        // 30 Dec 2026: the Daily Report's own statements go to the DMs when they are set.
        if (approvalRoute(row.statement, dmUsers) === 'dm') {
          const results = await postB2CJobsToDms(token, dmUsers, [{
            statement: row.statement, messages: row.messages || [],
            image: row.image_png_base64 ? { pngBase64: row.image_png_base64, filename: row.image_filename || 'ceo-b2c-cashflow' } : null,
          }])
          const failures = dmFailureText(results)
          const okAny = results.some(r => r.ok)
          await logReport({ report_type: logType + ' dm', recipients: dmUsers.map(u => 'slack-dm:' + u.id), status: okAny ? 'sent' : 'failed', error: failures ? failures.slice(0, 500) : undefined, triggered_by: actor })
          if (okAny) await logReport({ report_type: logType, recipients: dmUsers.map(u => 'slack-dm:' + u.id), status: 'sent', triggered_by: actor })
          if (meta.channel && meta.ts) {
            const noteLine = note ? '\n>' + note : ''
            await slackUpdateBlocks(token, meta.channel, meta.ts, 'Approved', [
              { type: 'section', text: { type: 'mrkdwn', text: `✅ *Approved by @${actor}* - sent by ${dmLabel(dmUsers)}.` + (failures ? ' Not delivered: ' + failures : '') + noteLine } },
            ]).catch(() => {})
          }
          return
        }
        if (hook.mode === 'bot' && hook.channel) {
          let parentTs = null
          for (const m of (row.messages || [])) { const t = await slackPostReportMessage(token, hook.channel, m); if (!parentTs) parentTs = t }
          // Frozen at pending-creation time (see savePendingB2CReport) --
          // posted as its own top-level message, same as the on-page manual
          // 'sheet image' send, since the image IS the report rather than an
          // attachment to the table message above it.
          if (row.image_png_base64) {
            try {
              const files = [await slackUploadFile(token, {
                filename: (row.image_filename || 'ceo-b2c-cashflow') + '.png',
                buffer: Buffer.from(row.image_png_base64, 'base64'), title: b2cImageTitle(row.statement),
              })]
              if (row.image_csv) files.push(await slackUploadFile(token, {
                filename: (row.image_filename || 'ceo-b2c-cashflow') + '.csv',
                buffer: Buffer.from(row.image_csv, 'utf8'), title: 'Cash Flow statement (CSV)',
              }))
              // 21 Dec 2026: in the Cash Flow table's thread, same as the review copy (was its own top-level message).
              await slackCompleteUpload(token, { files, channel: hook.channel, threadTs: parentTs || undefined })
            } catch (e) { console.error('[b2c approve] cashflow image upload (real channel) failed', e.message) }
          }
        }
        await logReport({ report_type: logType, recipients: ['slack:' + (hook.label || '?')], status: 'sent', triggered_by: actor })
        // 31 Dec 2026: an approved new-format P&L also sends the MTD version by DM, rebuilt from the
        // sheet, but only when the sheet still runs to the same day as the approved copy.
        let mtdLine = ''
        if (row.statement === 'pnl_new' && parseDmUsers(cfg.b2c_mtd_dm_users).length) {
          try {
            const approvedDay = (/(\d{4}-\d{2}-\d{2})$/.exec(row.image_filename || '') || [])[1] || null
            const data = await fetchB2CDataSafe()
            const rebuilt = await buildB2CNewPnlJobs(data, cfg)
            mtdLine = approvedDay && rebuilt.revenueTo !== approvedDay
              ? ' MTD version not sent: the sheet now runs to ' + rebuilt.revenueTo + ', the approved copy to ' + approvedDay + '.'
              : await sendB2CMtdDms(token, cfg, rebuilt.mtdJob, actor, ' approved')
          } catch (e) { mtdLine = ' MTD version failed: ' + e.message }
        }
        if (meta.channel && meta.ts) {
          const destLabel = hook.mode === 'bot' && hook.channel ? approvalDestinationLabel(hook) : '(destination not configured)'
          const noteLine = note ? '\n>' + note : ''
          await slackUpdateBlocks(token, meta.channel, meta.ts, 'Approved', [
            { type: 'section', text: { type: 'mrkdwn', text: `✅ *Approved by @${actor}* - sent to ${destLabel}.${mtdLine}${noteLine}` } },
          ]).catch(() => {})
        }
      } catch (e) {
        await logReport({ report_type: logType, recipients: [], status: 'failed', error: e.message, triggered_by: actor })
      }
    }
    return { response_action: 'clear', _after: after }
  }

  if (view.callback_id === 'b2c_disapprove_modal') {
    const category = modalSelectValue(view, 'reason_category_block', 'reason_category_input')
    const reasonRaw = modalFieldValue(view, 'reason_block', 'reason_input').trim()
    if (!reasonRaw) return { response_action: 'errors', errors: { reason_block: "Say what's incorrect before sending." } }
    const reason = category ? '[' + category + '] ' + reasonRaw : reasonRaw

    const row = await claim({ status: 'rejected', reason, rejected_by: actor, rejected_at: new Date().toISOString() })
    if (!row) return { response_action: 'clear' } // already handled

    if (meta.channel && meta.ts) {
      await slackUpdateBlocks(token, meta.channel, meta.ts, 'Disapproved', [
        { type: 'section', text: { type: 'mrkdwn', text: `❌ *Disapproved by @${actor}*\n>${reason}` } },
      ]).catch(() => {})
    }

    const label = String(row.statement).startsWith('cashflow') ? 'Cash Flow' : (row.statement === 'pnl_new' ? 'P&L (new format)' : 'P&L')
    const notifyId = process.env.SLACK_DISAPPROVE_NOTIFY_USER_ID
    // Real bug fixed here: this used to log 'sent' just because notifyId was
    // SET, never checking whether slackSendDM actually succeeded -- a failed
    // DM (wrong/placeholder user id, revoked scope, anything) was silently
    // recorded as a success, with the real error only reaching a server
    // console nobody was watching. Now the DM's own outcome decides the log.
    let dmError = notifyId ? null : 'SLACK_DISAPPROVE_NOTIFY_USER_ID is not set'
    if (notifyId) {
      try {
        await slackSendDM(token, notifyId, `❌ *B2C ${label} report disapproved* by @${actor}\n>${reason}`)
      } catch (e) {
        dmError = e.message
        console.error('Slack DM to SLACK_DISAPPROVE_NOTIFY_USER_ID failed:', e)
      }
    }
    await logReport({
      report_type: 'b2c ' + row.statement + ' report (disapproved)',
      recipients: notifyId ? ['slack:dm:' + notifyId] : [],
      status: dmError ? 'failed' : 'sent',
      error: dmError,
      triggered_by: actor,
    })
    return { response_action: 'clear' }
  }

  return { response_action: 'clear' }
}

async function handleSlackReport(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) { await logSlackBlocked(null, 'send', 'Not signed in'); return res.status(401).json({ error: 'Not signed in' }) }

  // Same per-page gate as every other Slack path: a real PAGE_LIST id from the
  // caller, and admin-only when an older caller sends none.
  const { dashboardId, slackTarget, filename, versionId, messages, pngBase64, pngs, csv, pixelRatio, rowCount, ceoPin, confirm, rawChannelName } = req.body || {}
  if (!dashboardId ? me.role !== 'admin' : !canAccessDashboard(me.role, dashboardId)) {
    await logSlackBlocked(me, 'send', dashboardId
      ? 'No access to page "' + dashboardId + '" (role ' + String(me.role).slice(0, 40) + '), version ' + (versionId || '-') + ', target ' + (slackTarget || '-')
      : 'No dashboardId sent and caller is not admin, target ' + (slackTarget || '-'))
    return res.status(403).json({ error: 'Forbidden' })
  }
  const list = Array.isArray(messages) ? messages.filter(m => m && m.text) : []
  if (!list.length) { await logSlackBlocked(me, 'send', 'Nothing to post (' + (dashboardId || '-') + ', version ' + (versionId || '-') + ')'); return res.status(400).json({ error: 'Nothing to post' }) }
  if (list.length > 6) { await logSlackBlocked(me, 'send', 'More than 6 messages (' + list.length + ') from ' + (dashboardId || '-')); return res.status(400).json({ error: 'A report is capped at 6 messages' }) }

  // A guarded channel is one the CEO is in, and it is the only kind that is gated.
  // Two things have to be true, checked here on the server: the caller sent the
  // exact confirmation phrase, and the PIN verifies. Nothing touches Slack until
  // both pass. Deliberately NOT admin-gated (removed 2026-09-18, direct
  // instruction: "every one can send slack report even with viewer access but
  // they should know the pin obviously") -- anyone with page access to this
  // report who knows the phrase and the PIN can send, same as before for an
  // admin; only SETTING/changing the PIN (handleCeoPin's 'set' action) stays
  // admin-only, since that's what actually controls who can be trusted with it.
  const guardFam = normaliseTarget(slackTarget).family
  // Guarded means the CEO is in that channel. Which ones those are lives in
  // shared/slackChannels.mjs, so a new channel can never quietly arrive unlocked.
  const guardSpec = SLACK_TARGETS[guardFam] || null
  const wantsCeo = !!(guardSpec && guardSpec.guarded)
  if (wantsCeo) {
    if (!phraseMatches(guardFam, confirm)) {
      await logSlackBlocked(me, 'send', 'Confirmation phrase missing or wrong for ' + guardFam + ' (' + (dashboardId || '-') + ')')
      return res.status(400).json({ error: 'Type ' + confirmPhrase(guardFam) + ' to confirm this send.', code: 'need_confirm' })
    }
    const chk = await verifyCeoPin(ceoPin, me.email)
    if (!chk.ok) {
      await logReport({ report_type: 'ceo report pin failed', recipients: [me.email], status: 'failed', error: chk.code, triggered_by: me.email })
      return res.status(chk.code === 'locked' ? 429 : 401).json({
        error: chk.message, code: chk.code,
        failsLeft: chk.failsLeft === undefined ? null : chk.failsLeft,
        lockedForSec: chk.lockedForSec === undefined ? null : chk.lockedForSec,
      })
    }
  }

  const cfg = await getReportConfig()
  const hook = resolveSlackTarget(cfg, slackTarget, { allowGuarded: wantsCeo, rawLabel: rawChannelName })
  if (hook.mode !== 'bot' || !hook.channel) {
    await logSlackBlocked(me, 'send', 'Destination not usable: ' + (hook.missing || ('mode ' + hook.mode + ', no channel')) + ' target ' + (slackTarget || '-'))
    return res.status(400).json({ error: 'Posting a report needs SLACK_BOT_TOKEN plus a channel (files:write) -- an Incoming Webhook cannot upload files.' })
  }

  // channelHandle only knows the fixed shared/slackChannels.mjs list -- a
  // 'raw:' key (Browse Channel) already carries its own real label straight
  // off hook.label, so prefer that whenever it's actually a '#name'.
  const targetLabel = hook.label && hook.label.startsWith('#') ? hook.label : channelHandle(hook.key)
  const logType = 'slack pm report ' + (versionId || 'v7') + (hook.key === 'test' ? ' (test)' : ' (' + targetLabel + ')')
  try {
    // Sequential on purpose: Slack orders by arrival, so posting in parallel would
    // let message 3 land above message 1.
    let attachTs = null
    // A message flagged imageIsMessage (b2cReport.js's buildB2CCashflowImage)
    // IS the report -- there's no separate table/summary worth a leading post
    // of its own. Skip posting it and carry its text forward as the file
    // upload's own initial_comment instead, so the PNG lands as a normal
    // top-level channel message (no threadTs) with the caption riding along,
    // rather than a near-duplicate caption message with the actual image
    // buried a tap away in its thread.
    let imageInitialComment = null
    for (const m of list) {
      if (m.imageIsMessage) { imageInitialComment = m.text; continue }
      const ts = await slackPostReportMessage(hook.token, hook.channel, m)
      if (m.attach && !attachTs) attachTs = ts
      // A picture that belongs to THIS message goes into THIS message's own thread
      // (one picture under each team's table, say), not into one shared thread.
      if (m.threadPng && m.threadPng.base64 && ts) {
        const f = await slackUploadFile(hook.token, {
          filename: String(m.threadPng.name || 'image').replace(/[^a-z0-9._-]+/gi, '-') + '.png',
          buffer: Buffer.from(m.threadPng.base64, 'base64'),
          title: String(m.threadPng.title || m.threadPng.name || 'Image').slice(0, 120),
        })
        await slackCompleteUpload(hook.token, { files: [f], channel: hook.channel, threadTs: ts, initialComment: null })
      }
    }
    const extraPngs = Array.isArray(pngs) ? pngs.filter(x => x && x.base64).slice(0, 8) : []
    if (pngBase64 || csv || extraPngs.length) {
      const stamp = new Date().toISOString().slice(0, 10)
      const base = String(filename || 'overall').replace(/[^a-z0-9._-]+/gi, '-')
      const files = []
      if (pngBase64) files.push(await slackUploadFile(hook.token, {
        filename: base + '-' + stamp + '.png', buffer: Buffer.from(pngBase64, 'base64'), title: 'PM summary table',
      }))
      // Several pictures in one thread (one per team, for example). Each is a
      // { name, title, base64 }; they ride the same thread as the first attach message.
      for (const x of extraPngs) files.push(await slackUploadFile(hook.token, {
        filename: String(x.name || 'image').replace(/[^a-z0-9._-]+/gi, '-') + '.png', buffer: Buffer.from(x.base64, 'base64'), title: String(x.title || x.name || 'Image').slice(0, 120),
      }))
      if (csv) files.push(await slackUploadFile(hook.token, {
        filename: base + '-' + stamp + '.csv', buffer: Buffer.from(String(csv), 'utf8'), title: 'PM summary (full data)',
      }))
      if (files.length) {
        const scaledNote = (pixelRatio && pixelRatio < 2) ? '_Image scaled down to fit the upload size limit._' : null
        const initialComment = attachTs ? null : [imageInitialComment, scaledNote].filter(Boolean).join('\n\n') || null
        await slackCompleteUpload(hook.token, {
          files, channel: hook.channel, threadTs: attachTs, initialComment,
        })
      }
    }
    await logReport({ report_type: logType, recipients: ['slack:' + hook.label], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, success: true, channel: hook.label, posted: list.length, rowCount: rowCount || 0 })
  } catch (e) {
    await logReport({ report_type: logType, recipients: ['slack:' + hook.label], status: 'failed', error: e.message, triggered_by: me.email })
    return res.status(500).json({ error: e.message })
  }
}

// Futwork daily conversion report (2026-11-17): a picture of the Overall (BigQuery) funnel by source,
// yesterday + month to date, sent as a Slack DM to Futwork (our calling partner) every day at 11 AM IST.
// Built by lib/futworkDailyReport.mjs. Cron: x-cron-secret / Bearer CRON_SECRET (workflow
// futwork-daily-report.yml, triggered by cron-job.org). Admin overrides: dryRun:true (build only, returns the
// picture as base64), to:'<channel or DM id>' (send somewhere else, for testing).
// Sent as Shivam Sharma (SLACK_USER_TOKEN) into his DM with Sneha Dubey (sneha@futwork.com).
// Shivam Sharma's DM with Sneha Dubey (sneha@futwork.com). Override: app_preferences.futwork_report_channel.
const FUTWORK_REPORT_DEFAULT_CHANNEL = 'D0B4TF3H4N7'
async function handleFutworkDailyReport(req, res) {
  const bearer = req.headers.authorization || ''
  const isCron = !!process.env.CRON_SECRET && (bearer === 'Bearer ' + process.env.CRON_SECRET || req.headers['x-cron-secret'] === process.env.CRON_SECRET)
  let triggeredBy = 'cron', isAdmin = false
  if (!isCron) {
    const { getSessionUser } = await import('../lib/auth.mjs')
    const me = getSessionUser(req)
    if (!me) return res.status(401).json({ error: 'Not signed in' })
    if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
    triggeredBy = me.email; isAdmin = true
  }
  const dryRun = isAdmin && req.body?.dryRun === true
  try {
    const { loadFutworkReportData, computeFutworkReport, renderFutworkReportPng, slackComment } = await import('../lib/futworkDailyReport.mjs')
    const data = await loadFutworkReportData({ sbUrl: SUPABASE_URL, sbKey: SUPABASE_SERVICE_KEY })
    const rep = computeFutworkReport(data)
    // Never send a report of zeros: if yesterday has no leads the overnight sync has not landed.
    if (!(rep.yday.total.leads > 0)) {
      await logReport({ report_type: 'futwork daily report', recipients: [], status: 'failed', error: 'no data for ' + rep.win.yIso, triggered_by: triggeredBy })
      return res.status(503).json({ ok: false, error: 'No leads for ' + rep.win.yIso + ' yet -- the Overall sync has not landed. Nothing was sent.' })
    }
    const png = renderFutworkReportPng(rep)
    const comment = slackComment(rep)
    const summary = { day: rep.win.yIso, yesterday: rep.yday.total, mtd: rep.mtd.total, syncedAt: rep.syncedAt }
    if (dryRun) return res.status(200).json({ ok: true, dryRun: true, comment, summary, png: png.toString('base64') })
    // Sent AS Shivam Sharma, not as the Quantum bot (2026-11-17): Sneha is in Futwork's own Slack workspace
    // (Slack Connect), and apps cannot open or post in DMs with another company's users (user_not_found /
    // channel_not_found). A person can, so this uses Shivam's user token from the Quantum app (user scopes
    // chat:write + files:write), stored in Vercel as SLACK_USER_TOKEN, and posts into his existing DM with her.
    const token = process.env.SLACK_USER_TOKEN
    if (!token) return res.status(500).json({ error: 'SLACK_USER_TOKEN is not configured -- add the Quantum app\'s User OAuth Token to Vercel' })
    let target = isAdmin && typeof req.body?.to === 'string' && /^[CGD][A-Z0-9]{8,}$/.test(req.body.to) ? req.body.to : null
    if (!target) {
      const pr = await fetch(`${SUPABASE_URL}/rest/v1/app_preferences?select=value&key=eq.futwork_report_channel`, { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } })
      const v = pr.ok ? ((await pr.json())[0] || {}).value : null
      target = (typeof v === 'string' && v) || FUTWORK_REPORT_DEFAULT_CHANNEL
    }
    const up = await slackUploadFile(token, { filename: 'daily-conversion-report-' + rep.win.yIso + '.png', buffer: png, title: 'Daily Conversion Report ' + rep.win.yIso })
    await slackCompleteUpload(token, { files: [up], channel: target, initialComment: comment })
    const channel = target
    await logReport({ report_type: 'futwork daily report', recipients: ['slack:' + target], status: 'sent', triggered_by: triggeredBy })
    return res.status(200).json({ ok: true, sentTo: target, channel, summary })
  } catch (e) {
    await logReport({ report_type: 'futwork daily report', recipients: [], status: 'failed', error: String(e.message || e).slice(0, 500), triggered_by: triggeredBy })
    return res.status(500).json({ ok: false, error: e.message })
  }
}

// Manager-level EBITDA report (AC, SR, VAS, Offline), read straight off the 'EBITDA View' tab of the ops sheet
// and posted through the Quantum bot: header + one native table per team, and a picture of each team in that
// team's own thread (lib/ebitdaManagerReport.mjs). Meant for the 3 PM IST schedule, but an admin can run it by
// hand too.
//   Destination: app_preferences.ebitda_report_destination (a Slack channel id). Until it is set the scheduled run
//   does NOT post anywhere (it reports skipped), so wiring the schedule up can never send by accident. A channel
//   the CEO is in (the guarded ones) is refused here, same rule as Browse Channel: those need the PIN flow.
//   Admin-only overrides in the body: destination:'test' (the sandbox channel), dryRun:true (parse + report the
//   numbers, post nothing).
async function handleEbitdaManagerReport(req, res) {
  const bearer = req.headers.authorization || ''
  const isCron = !!process.env.CRON_SECRET && (bearer === 'Bearer ' + process.env.CRON_SECRET || req.headers['x-cron-secret'] === process.env.CRON_SECRET)
  let triggeredBy = 'cron'
  let isAdmin = false
  if (!isCron) {
    const { getSessionUser } = await import('../lib/auth.mjs')
    const me = getSessionUser(req)
    if (!me) return res.status(401).json({ error: 'Not signed in' })
    if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
    triggeredBy = me.email
    isAdmin = true
  }
  const body = req.body || {}
  const dryRun = isAdmin && body.dryRun === true
  try {
    const grid = await readEbitdaView()
    const parsed = onlineOfflineParsed(parseEbitdaView(grid))
    // IST "yesterday" and the month fraction the sheet itself uses (days elapsed / days in month).
    const y = await ebitdaYesterday()
    const mons = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const daysInMonth = new Date(Date.UTC(y.getUTCFullYear(), y.getUTCMonth() + 1, 0)).getUTCDate()
    const dateLabel = y.getUTCDate() + ' ' + mons[y.getUTCMonth()]
    const proRata = y.getUTCDate() + '/' + daysInMonth
    const report = buildEbitdaReport(parsed, { dateLabel, proRata })
    if (dryRun) {
      return res.status(200).json({ ok: true, dryRun: true, dateLabel, proRata, totals: report.totals, recon: parsed.recon, teams: parsed.teams.map(t => ({ team: t.key, managers: t.rows.length, revenue: t.rev, cost: t.cost, ebitda: t.ebitda })) })
    }

    const cfg = await getReportConfig()
    let target = null
    let label = ''
    if (isAdmin && body.destination === 'test') {
      target = 'test'
    } else if (isAdmin && typeof body.destinationChannel === 'string' && /^C[A-Z0-9]{8,}$/.test(body.destinationChannel.trim())) {
      // One-off send by an admin to a specific channel id (still never a CEO-guarded room: resolveSlackTarget refuses those).
      target = 'raw:' + body.destinationChannel.trim()
      label = String(body.destinationLabel || body.destinationChannel).replace(/^#/, '')
    } else if (isAdmin && typeof body.destinationUser === 'string' && /^U[A-Z0-9]{8,}$/.test(body.destinationUser.trim())) {
      // One-off send by an admin as a direct message from the bot to one person (needs the bot's im:write scope).
      const dm = await (await fetch('https://slack.com/api/conversations.open', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + (process.env.SLACK_BOT_TOKEN || ''), 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ users: body.destinationUser.trim() }),
      })).json().catch(() => ({}))
      if (!dm.ok || !dm.channel || !dm.channel.id) return res.status(400).json({ error: 'Could not open a direct message: ' + (dm.error || 'unknown') })
      target = 'raw:' + dm.channel.id
      label = String(body.destinationLabel || 'direct message').replace(/^#/, '')
    } else {
      let dest = ''
      try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/app_preferences?select=value&key=eq.ebitda_report_destination`, {
          headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
        })
        const rows = await r.json()
        dest = rows && rows[0] && rows[0].value ? String(rows[0].value).trim() : ''
      } catch (e) { /* treated as not set */ }
      if (!dest) {
        return res.status(200).json({ ok: true, skipped: true, reason: 'No destination set (app_preferences.ebitda_report_destination). Nothing was posted.' })
      }
      target = 'raw:' + dest.replace(/^#/, '')
      label = dest
    }
    const hook = resolveSlackTarget(cfg, target, { allowGuarded: false, rawLabel: label })
    if (hook.mode !== 'bot' || !hook.channel) {
      return res.status(400).json({ error: hook.missing || 'The EBITDA report destination could not be resolved.' })
    }
    // Sequential on purpose: Slack orders by arrival.
    for (const m of report.messages) {
      const ts = await slackPostReportMessage(hook.token, hook.channel, m)
      if (m.threadPng && ts) {
        const f = await slackUploadFile(hook.token, {
          filename: String(m.threadPng.name || 'image').replace(/[^a-z0-9._-]+/gi, '-') + '.png',
          buffer: Buffer.from(m.threadPng.base64, 'base64'),
          title: String(m.threadPng.title || 'Image').slice(0, 120),
        })
        await slackCompleteUpload(hook.token, { files: [f], channel: hook.channel, threadTs: ts, initialComment: null })
      }
    }
    await logReport({ report_type: 'slack ebitda manager report (' + (hook.label || target) + ')', recipients: ['slack:' + (hook.label || target)], status: 'sent', triggered_by: triggeredBy })
    return res.status(200).json({ ok: true, success: true, channel: hook.label, posted: report.messages.length, totals: report.totals })
  } catch (e) {
    await logReport({ report_type: 'slack ebitda manager report', recipients: ['slack'], status: 'failed', error: e.message, triggered_by: triggeredBy })
    return res.status(500).json({ error: e.message })
  }
}

// Manager EBITDA page (B2C > Manager EBITDA): the EBITDA View tab exactly as the sheet holds it right now, plus the
// finished Slack messages (header + one native table per team, with each team's picture) so the page's Send to Slack
// preview and the real post are the same thing. Read fresh from the sheet through the service account on every
// call, never cached, so a change on the sheet shows on the page and in the report the next time either loads.
async function handleEbitdaManagerView(req, res) {
  const { getSessionUser, canAccessDashboard } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (!canAccessDashboard(me.role, 'ceo_b2c_manager_ebitda')) return res.status(403).json({ error: 'Forbidden' })
  // view: 'person' or 'manager' returns the live workbook's 'Person EBITDA' / 'Manager EBITDA' tab as it is
  // (rows 1-3 notes, 4 month band, 5 header, 6 total, 7+ rows), for the page's person / manager views.
  const tabView = String((req.body && req.body.view) || '')
  if (tabView === 'person' || tabView === 'manager') {
    try {
      const tab = tabView === 'person' ? 'Person EBITDA' : 'Manager EBITDA'
      const grid = await readEbitdaTab(EBITDA_SHEET_ID, tab, tabView === 'person' ? 'A1:AG900' : 'A1:AB200')
      res.setHeader('Cache-Control', 'no-store')
      return res.status(200).json({ ok: true, view: tabView, tab, readAt: new Date().toISOString(), grid })
    } catch (e) {
      return res.status(500).json({ error: e.message })
    }
  }
  try {
    // month: 'combined' (default, every month in EBITDA_MONTHS added together) or one month's key ('oct', 'nov', 'dec').
    const want = String((req.body && req.body.month) || (req.query && req.query.month) || 'combined')
    const picked = want === 'combined' ? EBITDA_MONTHS : EBITDA_MONTHS.filter(m => m.key === want)
    if (!picked.length) return res.status(400).json({ error: 'Unknown month ' + want })
    const mons = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    if (picked.length > 1) {
      const starts = await Promise.all(picked.map(m => ebitdaMonthStart(m.sheetId)))
      for (let i = 1; i < starts.length; i++) {
        if (starts[i] != null && starts[i - 1] != null && starts[i] <= starts[i - 1]) {
          return res.status(409).json({ error: 'The ' + picked[i].label + ' sheet is still set to the same month as ' + picked[i - 1].label + ', so the combined view would count that month twice. Switch the live sheet to the new month first (clear EBITDA View S1).' })
        }
      }
    }
    const loaded = await Promise.all(picked.map(async m => {
      const grid = await readEbitdaView(m.sheetId)
      const y = await ebitdaYesterday(m.sheetId)
      return { label: m.label, grid, parsed: onlineOfflineParsed(parseEbitdaView(grid)), sections: onlineOfflineSections(extractEbitdaViewSections(grid)), y }
    }))
    const last = loaded[loaded.length - 1]
    const y = last.y
    const dateLabel = y.getUTCDate() + ' ' + mons[y.getUTCMonth()]
    const daysInMonth = new Date(Date.UTC(y.getUTCFullYear(), y.getUTCMonth() + 1, 0)).getUTCDate()
    const proRata = y.getUTCDate() + '/' + daysInMonth
    // The Combined tab (live workbook) carries the combined team tables (with the October moves: managers who left are
    // counted under the manager their people went to) and one senior manager table per view. Read it once.
    // Through column P: the Combined senior manager table keeps its "Managers" list there (the page's pop-up needs it).
    const combinedGrid = await readEbitdaTab(EBITDA_SHEET_ID, EBITDA_COMBINED_TAB, 'A1:P320')
    const sm = extractSeniorManagers(combinedGrid, want === 'combined' ? 'Combined' : picked[0].label)
    let report, reportNov = null, sheetOut, latestSheet = null, monthSheets = null
    if (loaded.length === 1) {
      report = buildEbitdaReport(last.parsed, { dateLabel, proRata, seniorManagers: sm && sm.parsed })
      sheetOut = last.sections
    } else {
      const names = loaded.map(l => l.label.slice(0, 3)).join(' + ')
      // Combined = the Combined tab as it is (October + November, with the October moves), not a sum done here.
      const combinedParsed = onlineOfflineParsed(parseEbitdaView(combinedGrid))
      // "Nov break-even" column: revenue each manager / senior manager still needs by month end for EBITDA 0, from
      // the latest month's own figures (same rule as the office TV). Days from the report's own cut-off date.
      const daysDone = y.getUTCDate()
      const beTeam = new Map()
      last.parsed.teams.forEach(t => t.rows.forEach(r => beTeam.set(t.key + '|' + r.name, breakEvenNeed(r, daysDone, daysInMonth))))
      const smLast = extractSeniorManagers(combinedGrid, last.label)
      const beSm = new Map()
      if (smLast) smLast.parsed.rows.forEach(r => beSm.set(r.name, breakEvenNeed(r, daysDone, daysInMonth, { vas: r.managers && r.managers.split(',').map(m => m.trim()).filter(Boolean).every(m => VAS_BREAK_EVEN_MANAGERS.includes(m)) })))
      const headerTitle = 'Overall EBITDA, ' + names + ' (as on ' + dateLabel + ')'
      const noteText = 'Online and Offline teams only. ' + loaded.map(l => l.label).join(' plus ') + ' added together (' + COMBINED_LABEL + '); the latest month is month to date, as on ' + dateLabel + '. Past months follow each person: people still here count under their current manager; teams that have since been merged or closed are not in the tables; their figures are in the last message, Earlier teams. Team shows the latest month headcount. Sorted by EBITDA, highest first. A picture of each table is in its thread.'
      // Version EB1 (unchanged, as sent up to 30 Nov): no Nov rev / Nov cost columns.
      report = buildEbitdaReport(combinedParsed, {
        dateLabel, proRata, seniorManagers: sm && sm.parsed, breakEven: { team: beTeam, sm: beSm }, headerTitle, noteText,
      })
      // Version EB2 (owner, 1 Dec 2026): adds "Nov rev" / "Nov cost" before "EBITDA Nov", the latest month's own revenue
      // and cost per row. Built from its own fresh parse: the report writes onto the parsed rows and the pictures are
      // drawn lazily from them, so sharing one parse would leak the extra columns into EB1's pictures.
      const nfTeam = new Map()
      last.parsed.teams.forEach(t => t.rows.forEach(r => nfTeam.set(t.key + '|' + r.name, { rev: r.rev, cost: r.cost })))
      const nfSm = new Map()
      if (smLast) smLast.parsed.rows.forEach(r => nfSm.set(r.name, { rev: r.rev, cost: r.cost }))
      const sm2 = extractSeniorManagers(combinedGrid, 'Combined')
      const leftByMonth = loaded.map(l => { const s = extractSeniorManagers(combinedGrid, l.label); const r = s && s.parsed.rows.find(x => /^left the company$/i.test(String(x.name).trim())); return { label: l.label, row: r || null } })
      reportNov = buildEbitdaReport(onlineOfflineParsed(parseEbitdaView(combinedGrid)), {
        dateLabel, proRata, seniorManagers: sm2 && sm2.parsed, leftByMonth, breakEven: { team: beTeam, sm: beSm }, novFigures: { team: nfTeam, sm: nfSm }, headerTitle, noteText,
      })
      sheetOut = onlineOfflineSections(extractEbitdaViewSections(combinedGrid))
      // The latest month's own tables (same rows), so the page can show each month's revenue / cost / EBITDA beside the
      // combined figures: latest month from its tab, earlier month = Combined minus latest (October moves included).
      latestSheet = { label: last.label, ...last.sections, seniorManagers: smLast ? smLast.section : null }
      // Every month's own tables (oldest first), so the page can show each month beside Combined (3 months from Dec 2026).
      monthSheets = loaded.map(l => { const s = extractSeniorManagers(combinedGrid, l.label); return { label: l.label, ...l.sections, seniorManagers: s ? s.section : null } })
    }
    if (sm) sheetOut = { ...sheetOut, seniorManagers: sm.section }
    // pictures: false (the page's own read) skips drawing the thread pictures, which are only needed to send to
    // Slack; the page asks again with pictures when Send to Slack is pressed.
    const withPictures = !(req.body && req.body.pictures === false)
    const mat = msgs => (withPictures ? materialiseMessages(msgs) : msgs.map(m => ({ text: m.text, blocks: m.blocks })))
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json({
      ok: true,
      readAt: new Date().toISOString(),
      month: want,
      months: [{ key: 'combined', label: 'Combined' }].concat(EBITDA_MONTHS.map(m => ({ key: m.key, label: m.label }))),
      dateLabel, proRata,
      totals: report.totals,
      sheet: sheetOut,
      latestSheet: latestSheet || undefined,
      monthSheets: monthSheets || undefined,
      messages: mat(report.messages),
      // EB2 (Combined only): same report plus Nov rev / Nov cost. Single-month views have no EB2 difference.
      messagesNov: reportNov ? mat(reportNov.messages) : undefined,
    })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

// Admin-only: remove lines starting with a given prefix from the text blocks of ONE message the bot posted, in place
// (chat.update, everything else in the message stays as it was). dryRun:true only reports what would change.
async function handleSlackEditBotMessage(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not configured' })
  const channel = String(req.body?.channel || '').trim()
  const ts = String(req.body?.ts || '').trim()
  const prefix = String(req.body?.removeLinesStartingWith || '')
  const dryRun = req.body?.dryRun === true
  // setTableRows: array of rows (array of strings) that replaces the TEXT of the cells of the message's native table,
  // keeping every cell's style (bold, alignment) and the header row. Used to correct figures without deleting the post.
  const setRows = Array.isArray(req.body?.setTableRows) ? req.body.setTableRows.map(r => Array.isArray(r) ? r.map(c => String(c)) : null) : null
  if (setRows && setRows.some(r => !r)) return res.status(400).json({ error: 'setTableRows must be an array of arrays of strings' })
  // copyBlocksFrom {channel, ts}: replace the whole content of the target message with another bot message's blocks
  // (the corrected version, posted to the sandbox first). Both must be the bot's own messages.
  const copyFrom = req.body?.copyBlocksFrom && typeof req.body.copyBlocksFrom === 'object' ? req.body.copyBlocksFrom : null
  // replaceWith {text, blocks, threadPng?}: replace the whole content of a bot post with the given blocks (e.g. the
  // corrected report straight from ebitda_manager_view), and, when threadPng {base64, name, title} is given, upload
  // that picture into the post's thread and then delete the bot's old replies (and their files) there.
  const repl = req.body?.replaceWith && typeof req.body.replaceWith === 'object' ? req.body.replaceWith : null
  if (repl) {
    if (!/^[CG][A-Z0-9]{8,}$/.test(channel) || !/^\d+\.\d+$/.test(ts)) return res.status(400).json({ error: 'channel and ts are required' })
    const blocks = Array.isArray(repl.blocks) ? repl.blocks : null
    const png = repl.threadPng && typeof repl.threadPng === 'object' && repl.threadPng.base64 ? repl.threadPng : null
    if (!blocks && !png) return res.status(400).json({ error: 'replaceWith needs blocks and/or threadPng' })
    const sget = async (method, params) => (await fetch('https://slack.com/api/' + method + '?' + new URLSearchParams(params).toString(), { headers: { Authorization: `Bearer ${token}` } })).json()
    const spost = async (method, params) => (await fetch('https://slack.com/api/' + method, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() })).json()
    try {
      const auth = await sget('auth.test', {})
      const rep = await sget('conversations.replies', { channel, ts, limit: '100' })
      if (!rep.ok) return res.status(404).json({ error: 'message not found: ' + (rep.error || '') })
      const msgs = rep.messages || []
      const parent = msgs[0]
      if (!parent || parent.ts !== ts) return res.status(404).json({ error: 'message not found' })
      if (parent.user !== auth.user_id) return res.status(403).json({ error: 'Not a bot message' })
      const oldReplies = msgs.slice(1).filter(m => m.user === auth.user_id)
      if (dryRun) return res.status(200).json({ ok: true, dryRun: true, parentText: String(parent.text || '').slice(0, 120), oldBlocks: (parent.blocks || []).length, newBlocks: blocks ? blocks.length : null, oldBotReplies: oldReplies.length, oldFiles: oldReplies.reduce((a, m) => a + (m.files || []).length, 0), otherReplies: msgs.length - 1 - oldReplies.length, newPicture: png ? String(png.name || '') : null })
      if (blocks) await slackUpdateBlocks(token, channel, ts, String(repl.text || parent.text || 'Report'), blocks)
      let uploaded = false, deletedReplies = 0, deletedFiles = 0
      if (png) {
        const f = await slackUploadFile(token, {
          filename: String(png.name || 'image').replace(/[^a-z0-9._-]+/gi, '-') + '.png',
          buffer: Buffer.from(png.base64, 'base64'),
          title: String(png.title || png.name || 'Image').slice(0, 120),
        })
        await slackCompleteUpload(token, { files: [f], channel, threadTs: ts, initialComment: null })
        uploaded = true
        // Only after the fresh picture is in: remove the bot's old replies (pictures) in this thread.
        for (const m of oldReplies) {
          for (const file of (m.files || [])) { const d = await spost('files.delete', { file: file.id }); if (d.ok) deletedFiles++ }
          const d = await spost('chat.delete', { channel, ts: m.ts })
          if (d.ok || d.error === 'message_not_found') deletedReplies++
        }
      }
      await logReport({ report_type: 'slack edit bot message (replace content' + (png ? ' + thread picture' : '') + ')', recipients: ['slack:' + channel], status: 'sent', triggered_by: me.email })
      return res.status(200).json({ ok: true, updatedBlocks: !!blocks, uploaded, deletedReplies, deletedFiles })
    } catch (e) {
      return res.status(500).json({ error: e.message })
    }
  }
  if (copyFrom) {
    if (!/^[CG][A-Z0-9]{8,}$/.test(channel) || !/^\d+\.\d+$/.test(ts) || !/^[CG][A-Z0-9]{8,}$/.test(String(copyFrom.channel || '')) || !/^\d+\.\d+$/.test(String(copyFrom.ts || ''))) return res.status(400).json({ error: 'channel, ts and copyBlocksFrom {channel, ts} are required' })
    try {
      const auth = await (await fetch('https://slack.com/api/auth.test', { headers: { Authorization: `Bearer ${token}` } })).json()
      const getOne = async (ch, t) => {
        const h = await (await fetch('https://slack.com/api/conversations.history?' + new URLSearchParams({ channel: ch, latest: t, inclusive: 'true', limit: '1' }).toString(), { headers: { Authorization: `Bearer ${token}` } })).json()
        const m = h.ok && h.messages && h.messages[0]
        return m && m.ts === t ? m : null
      }
      const [target, source] = await Promise.all([getOne(channel, ts), getOne(copyFrom.channel, copyFrom.ts)])
      if (!target || !source) return res.status(404).json({ error: 'target or source message not found' })
      if (target.user !== auth.user_id || source.user !== auth.user_id) return res.status(403).json({ error: 'Not a bot message' })
      if (!Array.isArray(source.blocks) || !source.blocks.length) return res.status(400).json({ error: 'source message has no blocks' })
      if (req.body?.dryRun === true) return res.status(200).json({ ok: true, dryRun: true, targetBlocks: (target.blocks || []).length, sourceBlocks: source.blocks.length, sourceText: String(source.text || '').slice(0, 200) })
      await slackUpdateBlocks(token, channel, ts, source.text || 'Report', source.blocks)
      await logReport({ report_type: 'slack edit bot message (replace content)', recipients: ['slack:' + channel], status: 'sent', triggered_by: me.email })
      return res.status(200).json({ ok: true, replacedWith: copyFrom.ts })
    } catch (e) {
      return res.status(500).json({ error: e.message })
    }
  }
  if (!/^[CG][A-Z0-9]{8,}$/.test(channel) || !/^\d+\.\d+$/.test(ts) || (!setRows && prefix.length < 5)) return res.status(400).json({ error: 'channel, ts and removeLinesStartingWith (5+ chars) or setTableRows are required' })
  try {
    const auth = await (await fetch('https://slack.com/api/auth.test', { headers: { Authorization: `Bearer ${token}` } })).json()
    const h = await (await fetch('https://slack.com/api/conversations.history?' + new URLSearchParams({ channel, latest: ts, inclusive: 'true', limit: '1' }).toString(), { headers: { Authorization: `Bearer ${token}` } })).json()
    const msg = h.ok && h.messages && h.messages[0]
    if (!msg || msg.ts !== ts) return res.status(404).json({ error: 'message not found: ' + (h.error || '') })
    if (msg.user !== auth.user_id) return res.status(403).json({ error: 'Not a bot message' })
    if (setRows) {
      const setCellText = (cell, text) => {
        if (!cell || typeof cell !== 'object') return cell
        if (cell.type === 'raw_text') return { ...cell, text }
        let done = false
        const walk = n => {
          if (Array.isArray(n)) return n.map(walk)
          if (!n || typeof n !== 'object') return n
          if (n.type === 'text') { const t = done ? '' : text; done = true; return { ...n, text: t } }
          const out = { ...n }
          if (Array.isArray(n.elements)) out.elements = walk(n.elements)
          return out
        }
        return walk(cell)
      }
      const before = []
      let changedTable = false
      const nb = (msg.blocks || []).map(b => {
        if (b.type !== 'table' || changedTable) return b
        changedTable = true
        const old = b.rows || []
        before.push(...old.slice(0, 3).map(r => r.map(c => JSON.stringify(c).slice(0, 160))))
        if (setRows.length !== old.length - 1) throw new Error('row count mismatch: message has ' + (old.length - 1) + ' body rows, got ' + setRows.length)
        const rows = [old[0], ...setRows.map((vals, i) => old[i + 1].map((c, j) => setCellText(c, vals[j] != null ? vals[j] : '')))]
        return { ...b, rows }
      })
      if (!changedTable) return res.status(404).json({ error: 'no table block in that message' })
      if (dryRun) return res.status(200).json({ ok: true, dryRun, sampleOldCells: before, newFirstRow: setRows[0] })
      await slackUpdateBlocks(token, channel, ts, msg.text || 'Report', nb)
      await logReport({ report_type: 'slack edit bot message (table figures)', recipients: ['slack:' + channel], status: 'sent', triggered_by: me.email })
      return res.status(200).json({ ok: true, updatedRows: setRows.length })
    }
    let removed = 0
    const fix = t => String(t).split('\n').filter(l => { if (l.startsWith(prefix)) { removed++; return false } return true }).join('\n')
    const blocks = (msg.blocks || []).map(b => {
      if (b.type === 'context') return { ...b, elements: (b.elements || []).map(e => (e.type === 'mrkdwn' || e.type === 'plain_text') ? { ...e, text: fix(e.text) } : e) }
      if (b.type === 'section' && b.text) return { ...b, text: { ...b.text, text: fix(b.text.text) } }
      return b
    })
    if (!removed) return res.status(200).json({ ok: true, removed: 0, note: 'nothing matched' })
    if (dryRun) return res.status(200).json({ ok: true, dryRun, removed })
    await slackUpdateBlocks(token, channel, ts, msg.text || 'Report', blocks)
    await logReport({ report_type: 'slack edit bot message', recipients: ['slack:' + channel], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, removed })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

// Admin-only clean-up of messages the Quantum bot posted (used to pull back a report that went out too early).
// Only the bot's OWN messages can be deleted (Slack enforces that for chat.delete), and anything a person wrote,
// including replies in the threads, is left alone. For each parent `ts` it removes the bot's thread replies first
// (pictures: files.delete, then chat.delete) and then the parent. dryRun:true only lists what would go.
async function handleSlackDeleteBotMessages(req, res) {
  const { getSessionUser } = await import('../lib/auth.mjs')
  const me = getSessionUser(req)
  if (!me) return res.status(401).json({ error: 'Not signed in' })
  if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) return res.status(500).json({ error: 'SLACK_BOT_TOKEN is not configured' })
  const channel = String(req.body?.channel || '').trim()
  const list = Array.isArray(req.body?.ts) ? req.body.ts.map(String).filter(t => /^\d+\.\d+$/.test(t)).slice(0, 40) : []
  const dryRun = req.body?.dryRun === true
  if (!/^[CG][A-Z0-9]{8,}$/.test(channel) || !list.length) return res.status(400).json({ error: 'channel (id) and ts (array) are required' })
  const post = async (method, params) => {
    const r = await fetch('https://slack.com/api/' + method, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() })
    return r.json()
  }
  const get = async (method, params) => {
    const r = await fetch('https://slack.com/api/' + method + '?' + new URLSearchParams(params).toString(), { headers: { Authorization: `Bearer ${token}` } })
    return r.json()
  }
  try {
    const auth = await get('auth.test', {})
    const botUser = auth.user_id
    const out = []
    for (const ts of list) {
      const item = { ts, parent: null, repliesDeleted: 0, filesDeleted: 0, repliesKept: 0 }
      const rep = await get('conversations.replies', { channel, ts, limit: '100' })
      if (!rep.ok) { item.parent = 'error: ' + rep.error; out.push(item); continue }
      const msgs = rep.messages || []
      const parent = msgs[0]
      if (!parent || parent.user !== botUser) { item.parent = 'skipped (not a bot message)'; out.push(item); continue }
      for (const m of msgs.slice(1)) {
        if (m.user !== botUser) { item.repliesKept++; continue }
        if (dryRun) { item.repliesDeleted++; item.filesDeleted += (m.files || []).length; continue }
        for (const f of (m.files || [])) {
          const d = await post('files.delete', { file: f.id })
          if (d.ok) item.filesDeleted++
        }
        const d = await post('chat.delete', { channel, ts: m.ts })
        if (d.ok || d.error === 'message_not_found') item.repliesDeleted++
      }
      if (dryRun) { item.parent = 'would delete' } else {
        const d = await post('chat.delete', { channel, ts })
        item.parent = d.ok ? 'deleted' : 'error: ' + d.error
      }
      out.push(item)
    }
    if (!dryRun) await logReport({ report_type: 'slack delete bot messages', recipients: ['slack:' + channel], status: 'sent', triggered_by: me.email })
    return res.status(200).json({ ok: true, dryRun, results: out })
  } catch (e) {
    return res.status(500).json({ error: e.message })
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  // bodyParser is off for this whole file (see the config export above) so every
  // request's JSON body -- Quantum's own callers and Slack's Events API alike --
  // is parsed here, once, from the raw bytes. Only Slack's own requests carry an
  // X-Slack-Signature header; everything else falls straight through unaffected.
  const rawBody = await readRawBody(req)
  const slackSig = req.headers['x-slack-signature']
  if (slackSig && !verifySlackSignature(rawBody, req.headers['x-slack-request-timestamp'], slackSig)) {
    return res.status(401).end('Invalid Slack signature')
  }

  // Slack Interactivity (a button click) arrives form-encoded with a `payload`
  // field, never as the JSON body every other caller here sends -- branched
  // off BEFORE the JSON.parse below, or the payload silently falls into that
  // parse's catch-and-ignore fallback and is lost. Signature verification
  // above already covers this request too (Slack signs Interactivity payloads
  // the same v0=HMAC scheme as Events API).
  const contentType = String(req.headers['content-type'] || '')
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams(rawBody.toString('utf8'))
    let payload = null
    try { payload = JSON.parse(form.get('payload') || 'null') } catch { payload = null }
    if (payload && payload.type === 'block_actions' && String(((payload.actions || [])[0] || {}).action_id || '').startsWith('qh_')) {
      await handleSlackHomeAction(payload).catch(e => console.error('Slack home action failed:', e))
      return res.status(200).end()
    }
    if (payload && payload.type === 'block_actions') {
      await handleSlackBlockAction(payload).catch(e => console.error('Slack block_actions failed:', e))
      return res.status(200).end()
    }
    if (payload && payload.type === 'view_submission') {
      // Slack needs this ack within 3s and reads response_action from the
      // body -- 'errors' keeps the modal open with an inline message (wrong
      // PIN, blank reason), 'clear' closes it once the real work is done.
      try {
        const result = await handleSlackViewSubmission(payload)
        const { _after, ...ackBody } = result || { response_action: 'clear' }
        res.status(200).json(ackBody)
        if (typeof _after === 'function') waitUntil(_after().catch(e => console.error('Slack approve post-ack work failed:', e)))
        return
      } catch (e) {
        console.error('Slack view_submission failed:', e)
        return res.status(200).json({ response_action: 'clear' })
      }
    }
    return res.status(200).end()
  }

  try { req.body = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {} } catch { req.body = {} }

  // Slack's own Events API payloads. url_verification is the one-time handshake
  // when Event Subscriptions is first turned on; event_callback is every real
  // event after that (only app_mention is subscribed to).
  if (req.body?.type === 'url_verification') {
    return res.status(200).json({ challenge: req.body.challenge })
  }
  if (req.body?.type === 'event_callback') {
    // A Claude round trip easily exceeds Slack's 3s ack window, so Slack re-sends
    // the SAME event with this header once it gives up waiting -- acknowledge and
    // do nothing, rather than answering the question a second time. The reply
    // itself is a separate outbound call (chat.postMessage) that doesn't depend
    // on this response reaching Slack in time, so awaiting it here is safe even
    // though it means this response is slow.
    if (req.headers['x-slack-retry-num']) return res.status(200).end()
    const event = req.body.event || {}
    if (event.type === 'app_home_opened') {
      await handleSlackHomeOpened(event).catch(e => console.error('slack app_home_opened failed', e))
    } else if (event.type === 'app_mention' && !event.bot_id) {
      await handleSlackAppMention(event).catch(e => console.error('slack app_mention failed', e))
    } else if (event.type === 'message') {
      if (b2cTriggerKind(event.text) && !event.subtype && !event.thread_ts) {
        // The report takes longer than Slack's 3s ack window, so answer now and finish in the background.
        waitUntil(handleB2CSlackTrigger(event).catch(e => console.error('b2c slack trigger failed', e)))
        return res.status(200).end()
      }
      await handleSlackThreadReply(event).catch(e => console.error('slack thread reply failed', e))
    }
    return res.status(200).end()
  }

  if ((req.body?.type || req.query?.type) === 'welcome_email_test') {
    // Admin-only preview of the new-user welcome email. Goes ONLY to the caller's own
    // address, never to anyone else, and is not wired to "add user" yet.
    const { getSessionUser: _gsu } = await import('../lib/auth.mjs')
    const me = _gsu(req)
    if (!me) return res.status(401).json({ error: 'Not signed in' })
    if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
    const RESEND_KEY = process.env.RESEND_API_KEY
    if (!RESEND_KEY) return res.status(500).json({ error: 'RESEND_API_KEY not configured' })
    const role = typeof req.body?.sampleRole === 'string' ? req.body.sampleRole : 'viewer:overall,meta_ads,leverage_careers,lq_ops'
    try {
      const cfg = await getReportConfig()
      const fromAddr = cfg.report_from_email
        ? `${cfg.report_from_name || 'Leverage Quantum'} <${cfg.report_from_email}>`
        : (process.env.REPORT_FROM_EMAIL || 'Leverage Quantum <quantum@platform.leverageedu.com>')
      const html = buildWelcomeEmail({ email: me.email, role, addedBy: me.email, jobTitle: req.body?.sampleTitle || 'Marketing' })
      const sendRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RESEND_KEY}` },
        body: JSON.stringify({ from: fromAddr, to: [me.email], subject: '[Test] Welcome to Leverage Quantum', html }),
      })
      const sendData = await sendRes.json()
      if (!sendRes.ok) throw new Error(sendData.message || JSON.stringify(sendData))
      await logReport({ report_type: 'welcome email (test)', recipients: [me.email], status: 'sent', triggered_by: me.email })
      return res.status(200).json({ ok: true, sentTo: me.email, id: sendData.id })
    } catch (e) {
      await logReport({ report_type: 'welcome email (test)', recipients: [me.email], status: 'failed', error: e.message, triggered_by: me.email })
      return res.status(500).json({ error: e.message })
    }
  }
  if ((req.body?.type || req.query?.type) === 'chat_answer') {
    return handleChatAnswerEmail(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'custom_html') {
    return handleCustomHtmlEmail(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_answer') {
    return handleSlackAnswer(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_test') {
    const me = getSessionUser(req)
    if (!me) return res.status(401).json({ error: 'Not signed in' })
    if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
    const cfg = await getReportConfig()
    const hook = resolveSlackTarget(cfg, req.body?.slackTarget || 'test')
    if (!hook.url && !hook.channel) return res.status(500).json({ error: hook.missing })
    try {
      await deliverToSlack(hook, buildSlackTestBlocks({ askedBy: me.email, channelLabel: hook.label, mode: hook.mode }))
      return res.status(200).json({ ok: true, success: true, channel: hook.label, mode: hook.mode })
    } catch (e) {
      return res.status(500).json({ error: e.message })
    }
  }

  if ((req.body?.type || req.query?.type) === 'slack_channel_list') {
    return handleSlackChannelList(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_bot_channels') {
    return handleSlackBotChannels(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_channel_history') {
    return handleSlackChannelHistory(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_export') {
    return handleSlackExport(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_export_image') {
    return handleSlackExportImage(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'ceo_pin') {
    return handleCeoPin(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_report') {
    return handleSlackReport(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_edit_bot_message') {
    return handleSlackEditBotMessage(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'b2c_new_pnl_channel_once') return handleB2CNewPnlChannelOnce(req, res)
  if ((req.body?.type || req.query?.type) === 'b2c_mtd_dm_send') {
    return handleB2CMtdDmSend(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'b2c_daily_dm_resend') {
    return handleB2CDailyDmResend(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'b2c_cashflow_resend') {
    return handleB2CCashflowResend(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'slack_delete_bot_messages') {
    return handleSlackDeleteBotMessages(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'futwork_daily_report') {
    return handleFutworkDailyReport(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'ebitda_manager_view') {
    return handleEbitdaManagerView(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'ebitda_manager_report') {
    return handleEbitdaManagerReport(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'unassigned_leads') {
    return handleUnassignedLeadsReport(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'b2c_daily_report') {
    return handleB2CDailyReport(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'b2c_new_pnl_report') {
    return handleB2CNewPnlReport(req, res)
  }
  if ((req.body?.type || req.query?.type) === 'b2c_daily_preview') {
    return handleB2CDailyPreview(req, res)
  }

  const RESEND_KEY = process.env.RESEND_API_KEY
  if (!RESEND_KEY) return res.status(500).json({ error: 'RESEND_API_KEY not configured' })

  const report_type  = req.body?.type || req.query?.type || 'daily'
  const triggered_by = req.body?.triggered_by || 'cron'
  const validTypes   = ['daily', 'weekly', 'monthly']
  if (!validTypes.includes(report_type)) return res.status(400).json({ error: `Invalid type. Use: ${validTypes.join(', ')}` })

  // This branch previously had NO auth check at all -- a fully anonymous request
  // could trigger a real email send to the whole recipient list, or (via
  // triggered_by:'test' + a custom `recipients` array) to any attacker-chosen
  // address, using the org's Resend account. The GitHub Actions cron has no user
  // session to present, so it authenticates with a shared secret header instead;
  // every other caller (e.g. an admin's "Send now"/"Send test" in Settings, which
  // already sends real credentials:'include' cookies) must be a real admin session.
  if (triggered_by === 'cron') {
    const provided = req.headers['x-cron-secret']
    if (!process.env.CRON_SECRET || provided !== process.env.CRON_SECRET) {
      return res.status(401).json({ error: 'Not signed in' })
    }
  } else {
    const { getSessionUser } = await import('../lib/auth.mjs')
    const me = getSessionUser(req)
    if (!me) return res.status(401).json({ error: 'Not signed in' })
    if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
  }

  let recipients = []
  try {
    let token = req.body?.token || null
    if (!token) token = await getStoredToken()
    if (!token) {
      await logReport({ report_type, recipients: [], status: 'failed', error: 'No Meta token', triggered_by })
      return res.status(400).json({ error: 'No Meta token. Connect Meta Ads first.' })
    }

    const bodyRecipients = Array.isArray(req.body?.recipients) ? req.body.recipients.filter(Boolean) : []
    if (triggered_by === 'test' && bodyRecipients.length) {
      // Test send: honour the explicit recipient list from the request (never the full DB list)
      const vettedTest = await vetRecipients(bodyRecipients)
      if (!vettedTest.allowed.length) {
        return res.status(400).json({ error: rejectedRecipientError(vettedTest), rejected: vettedTest.rejected })
      }
      recipients = vettedTest.allowed
    } else {
      recipients = await getRecipients(report_type)
      if (!recipients.length) recipients = ['shivam.sharma@leverageedu.com']
    }

  const cfg = await getReportConfig()
  // Auto-reports master switch: skip scheduled sends when disabled
  if (triggered_by === 'cron' && cfg.auto_reports_enabled === false) {
    await logReport({ report_type, recipients: [], status: 'skipped', error: 'Auto-reports disabled in Settings', triggered_by })
    return res.status(200).json({ ok: true, skipped: true, reason: 'auto_reports_disabled' })
  }
  const fromAddr = cfg.report_from_email
    ? `${cfg.report_from_name || 'Leverage Quantum'} <${cfg.report_from_email}>`
    : (process.env.REPORT_FROM_EMAIL || 'Leverage Quantum <quantum@platform.leverageedu.com>')
  const subjOverride = (cfg.report_subjects && cfg.report_subjects[report_type]) || null

    const { html, summary: reportSummary, periodLabel: reportPeriodLabel, typeLabel: reportTypeLabel } = await buildReport(token, report_type)
    const todayLabel = new Date().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' })
    const SUBJECTS = {
      daily:   `Meta Ads Daily Report - Yesterday · ${todayLabel}`,
      weekly:  `Meta Ads Weekly Report - Last 7 Days · ${todayLabel}`,
      monthly: `Meta Ads Monthly Report - Last 30 Days · ${todayLabel}`,
    }

    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${RESEND_KEY}` },
      body: JSON.stringify({
        from: fromAddr,
        to: recipients,
        subject: subjOverride || SUBJECTS[report_type],
        html,
      })
    })
    const sendData = await sendRes.json()
    if (!sendRes.ok) throw new Error(sendData.message || JSON.stringify(sendData))

    await logReport({ report_type, recipients, status: 'sent', triggered_by })

    // Cross-post a compact summary card to Slack alongside the email, if connected + enabled
    if (cfg.slack_auto_reports_enabled !== false) {
      const hook = resolveSlackTarget(cfg, 'prod')
      // resolveSlackTarget always returns an object, so check for an actual destination --
      // a truthiness test on the object alone would try (and fail) to post when nothing
      // is configured at all.
      if (hook.channel || hook.url) {
        try {
          await deliverToSlack(hook, buildSlackReportSummary({ typeLabel: reportTypeLabel, periodLabel: reportPeriodLabel, summary: reportSummary, todayLabel }))
        } catch (e) { console.error('[slack report]', e.message) }
      }
    }

    return res.status(200).json({ ok: true, success: true, recipients, id: sendData.id, report_type })

  } catch (e) {
    console.error('[send-report]', e.message)
    await logReport({ report_type, recipients, status: 'failed', error: e.message, triggered_by })
    return res.status(500).json({ error: e.message })
  }
}
