// B2C Daily Report by direct message (30 Dec 2026). When app_preferences.b2c_daily_dm_users is
// set, the Daily Report (old format: Daily P&L + Cash Flow) goes to those people's DMs from the
// Quantum bot instead of #b2c-leverage-core; the new-format report (statements pnl_new /
// cashflow_new) keeps going to the channel. Pure helpers, tested in tests/unit/b2cDailyDm.test.js.

const MAX_DM_USERS = 10
const USER_ID = /^[UW][A-Z0-9]{8,}$/
const DAILY_STATEMENTS = new Set(['pnl', 'cashflow'])

// Stored as [{ id, name }] (bare ids accepted). Anything that is not a Slack user id is dropped.
export function parseDmUsers(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const v of value) {
    const id = typeof v === 'string' ? v.trim() : (v && typeof v.id === 'string' ? v.id.trim() : '')
    if (!USER_ID.test(id) || seen.has(id)) continue
    seen.add(id)
    out.push({ id, name: v && typeof v === 'object' && typeof v.name === 'string' ? v.name.trim() : '' })
    if (out.length >= MAX_DM_USERS) break
  }
  return out
}

export function dmLabel(users) {
  return 'DM: ' + users.map(u => u.name || u.id).join(', ')
}

// Where an approved (or directly sent) report goes: the DMs for the Daily Report's own
// statements when DM users are set, otherwise the approval channel.
export function approvalRoute(statement, users) {
  return users && users.length && DAILY_STATEMENTS.has(statement) ? 'dm' : 'channel'
}

export function b2cImageTitle(statement) {
  return statement === 'pnl_new' ? 'B2C P&L (new format)' : 'Cash Flow statement'
}

// 31 Dec 2026: the MTD version goes once a day per person. report_logs rows for the day's MTD sends
// list who got it as 'slack-dm:<id>'; anyone in there is skipped by the next send that day.
export function sentDmIdsFromLogs(rows) {
  const ids = new Set()
  for (const r of rows || []) {
    for (const x of (r && Array.isArray(r.recipients) ? r.recipients : [])) {
      const m = /^slack-dm:([UW][A-Z0-9]+)$/.exec(String(x))
      if (m) ids.add(m[1])
    }
  }
  return ids
}

export function remainingDmUsers(users, sentIds) {
  return (users || []).filter(u => !sentIds.has(u.id))
}
