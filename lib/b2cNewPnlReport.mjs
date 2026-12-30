// Turns the 'New P&L' tab's two CSVs (table A1:G40, helper dates I1:J2) into the report job that
// api/send-report.mjs posts: the native-table message plus the picture for its thread. No fetch
// and no Slack here, so tests/integration/b2cNewPnlReport.test.js runs it on fixed CSVs.
import { parseNewPnlCsv, parseSheetDate, buildNewPnlMessage } from '../shared/b2cNewPnl.mjs'
import { renderNewPnlPng } from './b2cNewPnlImage.mjs'

export const NEW_PNL_STATEMENT = 'pnl_new'
export const NEW_PNL_IMAGE_TITLE = 'B2C P&L (new format)'

// The cell after "Revenue to" in the first line of the helper range -> '2026-12-28'. Searched by
// label, so it keeps working when columns are inserted before the helper dates.
export function revenueToFromDatesCsv(csv) {
  const first = String(csv || '').split(/\r?\n/)[0] || ''
  const cells = first.trim().replace(/^"|"$/g, '').split('","')
  const i = cells.findIndex(c => c.trim().toLowerCase() === 'revenue to')
  return i >= 0 ? parseSheetDate(cells[i + 1]) : null
}

export function buildNewPnlJob({ tableCsv, datesCsv }, opts) {
  const parsed = parseNewPnlCsv(tableCsv)
  if (!parsed.configured) throw new Error('The New P&L tab in the B2C sheet is empty or missing.')
  const revenueTo = revenueToFromDatesCsv(datesCsv)
  const message = buildNewPnlMessage(parsed, { revenueTo })
  let image = null
  try {
    image = {
      pngBase64: renderNewPnlPng(parsed, { revenueTo }).toString('base64'),
      csv: null,
      filename: 'b2c-pnl-new-format-' + (revenueTo || new Date().toISOString().slice(0, 10)),
      title: NEW_PNL_IMAGE_TITLE,
    }
  } catch (e) {
    // The table alone still carries every line; the picture is the extra.
    if (opts && opts.onImageError) opts.onImageError(e)
  }
  return { revenueTo, job: { statement: NEW_PNL_STATEMENT, messages: [message], image } }
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function shortDay(iso) {
  const [, m, d] = String(iso).split('-').map(Number)
  return m && d ? d + ' ' + MON[m - 1] : String(iso)
}

// Why the new-format report may NOT go straight to the channel (30 Dec 2026): the Daily Report's
// own sheet checks, plus the New P&L tab must run to the same day those checks looked at.
export function newPnlDirectProblems(checks, revenueTo) {
  if (!checks) return ['The sheet checks could not run.']
  const problems = [...(checks.problems || [])]
  if (!revenueTo) problems.push('The New P&L tab has no "Revenue to" date (I1:J1).')
  else if (checks.cutoff && revenueTo !== checks.cutoff) problems.push('The New P&L tab runs to ' + shortDay(revenueTo) + ', not ' + shortDay(checks.cutoff) + '.')
  return problems
}
