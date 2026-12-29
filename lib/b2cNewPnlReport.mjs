// Turns the 'New P&L' tab's two CSVs (table A1:G40, helper dates I1:J2) into the report job that
// api/send-report.mjs posts: the native-table message plus the picture for its thread. No fetch
// and no Slack here, so tests/integration/b2cNewPnlReport.test.js runs it on fixed CSVs.
import { parseNewPnlCsv, parseSheetDate, buildNewPnlMessage } from '../shared/b2cNewPnl.mjs'
import { renderNewPnlPng } from './b2cNewPnlImage.mjs'

export const NEW_PNL_STATEMENT = 'pnl_new'
export const NEW_PNL_IMAGE_TITLE = 'B2C P&L (new format)'

// '"Revenue to","12/28/2026"' (first line of I1:J2) -> '2026-12-28'
export function revenueToFromDatesCsv(csv) {
  const first = String(csv || '').split(/\r?\n/)[0] || ''
  const cells = first.trim().replace(/^"|"$/g, '').split('","')
  return parseSheetDate(cells[1])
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
