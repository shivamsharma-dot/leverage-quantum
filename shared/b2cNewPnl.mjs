// B2C P&L, new format (Akshay Chaturvedi's ask, Dec 2026): FYTD, JFM estimate and FY 2026-27
// (FYTD + JFM), each with % of revenue. Every number comes from the B2C workbook's 'New P&L'
// tab, which does all the arithmetic in formulas (see CLAUDE.md, 2026-12-29). This module only
// reads that tab's CSV and lays it out as a Slack message; it never recomputes a line.
// Pure: no fetch, no Slack, so it is unit-tested in tests/unit/b2cNewPnl.test.js.

const CR = 1e7
const LAKH = 1e5
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// The sheet's own bold rows (totals and the five cost groups).
export const NEW_PNL_BOLD = new Set([
  'Total revenue', '1. Product cost', '2. Offline cost', '3. Cost of marketing', '4. Cost of sales',
  '5. Cost of servicing', 'Total cost', 'Contribution profit', 'Corporate overheads', 'Corporate salary', 'EBITDA',
])

// A section heading with no numbers of its own (the sheet's "Revenue" row).
export const NEW_PNL_HEADINGS = new Set(['Revenue'])

function splitCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let q = false
  const s = String(text || '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter(r => r.some(c => String(c).trim() !== ''))
}

// '2,00,00,000' / '-15,000,000' / '0' -> number; '' -> null.
function num(v) {
  const s = String(v == null ? '' : v).replace(/[^0-9.-]/g, '')
  if (!s || s === '-' || s === '.') return null
  const n = Number(s)
  return isFinite(n) ? n : null
}

export function parseNewPnlCsv(csv) {
  const lines = splitCsv(csv)
  const body = lines.length && String(lines[0][0] || '').trim().toLowerCase() === 'line item' ? lines.slice(1) : lines
  // 30 Dec 2026: the tab gained an MTD column first (MTD | % | FYTD | % | JFM | % | FY | %). A
  // number in the 8th column means that layout; otherwise it is the older FYTD | JFM | FY one.
  const hasMtd = body.some(c => num(c[7]) != null)
  const rows = body
    .map(c => hasMtd
      ? { label: String(c[0] || '').trim(), mtd: num(c[1]), fytd: num(c[3]), jfm: num(c[5]), fy: num(c[7]) }
      : { label: String(c[0] || '').trim(), mtd: null, fytd: num(c[1]), jfm: num(c[3]), fy: num(c[5]) })
    .filter(r => r.label)
  return { configured: rows.some(r => r.fytd != null), hasMtd, rows }
}

// The tab's helper dates come back as the sheet shows them (M/D/YYYY).
export function parseSheetDate(v) {
  const s = String(v || '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
  if (!m) return null
  return m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
}

export function money(n) {
  if (n == null || !isFinite(n)) return '-'
  const a = Math.abs(n)
  const sg = n < 0 ? '-' : ''
  if (a >= CR) return sg + '\u20B9' + (a / CR).toFixed(2) + ' Cr'
  if (a >= LAKH) return sg + '\u20B9' + (a / LAKH).toFixed(2) + ' L'
  return sg + '\u20B9' + Math.round(a).toLocaleString('en-IN')
}

export function pct(v, total) {
  if (v == null || !isFinite(v) || !total) return '-'
  return (v / total * 100).toFixed(1) + '%'
}

// '2026-12-28' -> '28 Dec 2026'
export function longDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : ''
}

// '2026-12-28' -> '1 to 28 Dec 2026'
export function mtdLabel(revenueTo) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(revenueTo || ''))
  return m ? '1 to ' + Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : 'month to date'
}

export function fytdLabel(revenueTo) {
  const d = longDate(revenueTo)
  return d ? '1 Apr to ' + d : 'FYTD'
}

export const NEW_PNL_COLUMNS = ['Line item', 'FYTD', '% of rev', 'JFM est.', '% of rev', 'FY 2026-27 (est.)', '% of rev']
export const NEW_PNL_COLUMNS_MTD = ['Line item', 'MTD', '% of rev'].concat(NEW_PNL_COLUMNS.slice(1))
export const NEW_PNL_FOOTNOTE = 'Dec fixed costs are full month. Dec cost split and JFM are estimates. FY 2026-27 = FYTD + JFM.'

const cellText = v => ({ type: 'raw_text', text: v == null || v === '' ? '-' : String(v) })
const cellBold = v => ({ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: v == null || v === '' ? '-' : String(v), style: { bold: true } }] }] })

// One Slack message (native table) in the shape slackPostReportMessage and the approval flow use.
export function buildNewPnlMessage(parsed, opts) {
  const o = opts || {}
  const rows = (parsed && parsed.rows) || []
  const tot = rows.find(r => r.label === 'Total revenue') || {}
  const hasMtd = !!(parsed && parsed.hasMtd)
  const COLS = hasMtd ? NEW_PNL_COLUMNS_MTD : NEW_PNL_COLUMNS
  const plain = rows.filter(r => !NEW_PNL_HEADINGS.has(r.label)).map(r => [r.label]
    .concat(hasMtd ? [money(r.mtd), pct(r.mtd, tot.mtd)] : [])
    .concat([
      money(r.fytd), pct(r.fytd, tot.fytd),
      money(r.jfm), pct(r.jfm, tot.jfm),
      money(r.fy), pct(r.fy, tot.fy),
    ]))
  const strongRows = plain.map((r, i) => NEW_PNL_BOLD.has(r[0]) ? i : -1).filter(i => i >= 0)
  const tableRows = [COLS.map(cellBold)].concat(plain.map(r => r.map(NEW_PNL_BOLD.has(r[0]) ? cellBold : cellText)))
  const cols = COLS.map((_, i) => i === 0 ? { is_wrapped: true, align: 'left' } : { align: 'right' })
  const head = ':bar_chart: *B2C - P&L (new format)*'
  const sub = '_' + (hasMtd ? 'MTD: ' + mtdLabel(o.revenueTo) + '. ' : '') + 'FYTD: ' + fytdLabel(o.revenueTo) + '. JFM: Jan to Mar 2027 estimate. FY 2026-27: FYTD + JFM.' + (o.revenueTo ? ' Through ' + o.revenueTo + '.' : '') + '_'
  return {
    key: 'b2c_new_pnl', label: 'B2C - P&L (new format)', attach: true,
    text: head + '\n' + sub,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: head } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: sub }] },
      { type: 'table', block_id: 'b2c_new_pnl_table', column_settings: cols, rows: tableRows },
      { type: 'context', elements: [{ type: 'mrkdwn', text: NEW_PNL_FOOTNOTE }] },
    ],
    table: { columns: COLS.slice(), rows: plain, strongRows },
    context: NEW_PNL_FOOTNOTE,
  }
}
