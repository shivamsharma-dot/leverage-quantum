// Server-side picture of the B2C P&L in the new format (FYTD | JFM est. | FY 2026-27, each with
// % of revenue), posted in the thread under the native table. Same layout as the first FYTD
// image posted by hand on 29 Dec 2026: navy header, brand font, totals shaded, child lines
// indented. Drawn with @napi-rs/canvas like lib/cashflowStatementImage.mjs (no browser).
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import path from 'path'
import { fileURLToPath } from 'url'
import { NEW_PNL_BOLD, NEW_PNL_HEADINGS, NEW_PNL_FOOTNOTE, money, pct, fytdLabel, mtdLabel } from '../shared/b2cNewPnl.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
let fontsReady = false
function ensureFonts() {
  if (fontsReady) return
  GlobalFonts.registerFromPath(path.join(__dirname, 'fonts/PlusJakartaSans-Medium.ttf'), 'PJS Medium')
  GlobalFonts.registerFromPath(path.join(__dirname, 'fonts/PlusJakartaSans-Bold.ttf'), 'PJS Bold')
  GlobalFonts.registerFromPath(path.join(__dirname, 'fonts/PlusJakartaSans-ExtraBold.ttf'), 'PJS ExtraBold')
  fontsReady = true
}

const NAVY = '#1F3C84'
const INK = '#0F172A'
const BODY = '#475569'
const MUTED = '#64748B'
const RULE = '#E2E8F0'
const TOTAL_BG = '#F1F5F9'
const KEY_BG = '#E6F4FA'
const TOTALS = new Set(['Total revenue', 'Total cost'])
const KEYS = new Set(['Contribution profit', 'EBITDA'])

const SCALE = 2
const PAD = 32
const COL_LABEL = 330
const COL_AMT = 118
const COL_PCT = 80
const ROW_H = 30
const HEAD_H = 40

export function renderNewPnlPng(parsed, opts) {
  const rows = (parsed && parsed.rows) || []
  if (!rows.length) throw new Error('New P&L tab has no rows')
  ensureFonts()
  const o = opts || {}
  const tot = rows.find(r => r.label === 'Total revenue') || {}
  const keys = (parsed && parsed.hasMtd ? ['mtd'] : []).concat(['fytd', 'jfm', 'fy'])
  const W = PAD * 2 + COL_LABEL + keys.length * (COL_AMT + COL_PCT)
  const top = 104
  const H = top + HEAD_H + rows.length * ROW_H + 52
  const canvas = createCanvas(W * SCALE, H * SCALE)
  const ctx = canvas.getContext('2d')
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, W, H)
  ctx.textBaseline = 'middle'

  const text = (t, x, y, font, color, align) => { ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align || 'left'; ctx.fillText(t, x, y) }

  text('B2C - P&L (new format)', PAD, 44, '24px "PJS ExtraBold"', NAVY)
  text((keys[0] === 'mtd' ? 'MTD ' + mtdLabel(o.revenueTo) + '   ·   ' : '') + 'FYTD ' + fytdLabel(o.revenueTo) + '   ·   JFM = Jan to Mar 2027 estimate   ·   FY 2026-27 = FYTD + JFM', PAD, 76, '13px "PJS Medium"', MUTED)

  // Column right edges.
  const xs = []
  let x = PAD + COL_LABEL
  for (let i = 0; i < keys.length; i++) { x += COL_AMT; xs.push(x - 10); x += COL_PCT; xs.push(x - 12) }

  ctx.fillStyle = NAVY
  ctx.beginPath()
  ctx.roundRect(PAD, top, W - PAD * 2, HEAD_H, [8, 8, 0, 0])
  ctx.fill()
  const NAMES = { mtd: 'MTD', fytd: 'FYTD', jfm: 'JFM est.', fy: 'FY 2026-27 (est.)' }
  const heads = keys.flatMap(k => [NAMES[k], '% of rev'])
  text('Line item', PAD + 14, top + HEAD_H / 2, '13px "PJS Bold"', '#FFFFFF')
  heads.forEach((h, i) => text(h, xs[i], top + HEAD_H / 2, '13px "PJS Bold"', '#FFFFFF', 'right'))

  let y = top + HEAD_H
  for (const r of rows) {
    const heading = NEW_PNL_HEADINGS.has(r.label)
    const bold = NEW_PNL_BOLD.has(r.label)
    const child = !heading && !bold
    if (TOTALS.has(r.label) || KEYS.has(r.label)) {
      ctx.fillStyle = KEYS.has(r.label) ? KEY_BG : TOTAL_BG
      ctx.fillRect(PAD, y, W - PAD * 2, ROW_H)
    }
    const color = KEYS.has(r.label) ? NAVY : (child ? BODY : INK)
    const font = (KEYS.has(r.label) ? '14px "PJS ExtraBold"' : (child ? '13.5px "PJS Medium"' : '14px "PJS Bold"'))
    const mid = y + ROW_H / 2
    text(r.label, PAD + (child ? 34 : 14), mid, font, color)
    if (!heading) {
      const cells = keys.flatMap(k => [money(r[k]), pct(r[k], tot[k])])
      cells.forEach((c, i) => text(c, xs[i], mid, font, color, 'right'))
    }
    ctx.fillStyle = RULE
    ctx.fillRect(PAD, y + ROW_H - 1, W - PAD * 2, 1)
    y += ROW_H
  }

  text(NEW_PNL_FOOTNOTE, PAD, y + 26, '12px "PJS Medium"', MUTED)
  return canvas.toBuffer('image/png')
}
