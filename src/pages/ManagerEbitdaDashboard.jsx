import React, { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import Sidebar from '../components/Sidebar'
import Button from '../components/Button'
import Dropdown from '../components/Dropdown'
import KPICard from '../components/KPICard'
import SlackReportPanel from '../components/SlackReportPanel'
import { SlackIcon } from '../components/icons/BrandIcons'
import { DashboardSkeleton } from '../components/SkeletonLoader'
import { C, FONT } from '../ui/dashboardKit'
import { EBITDA_MANAGER_VERSIONS } from '../lib/ebitdaManagerReportVersion'
import { EBITDA_MANAGER_VERSION_V2 } from '../lib/ebitdaManagerReportVersionV2'
import { getSession, setSession } from '../lib/sessionLoad'

// Manager EBITDA (B2C). Three views, all read fresh from the ops workbook "Manager and SM-level EBITDA" through the
// service account (api/send-report.mjs, type=ebitda_manager_view):
//   - Team report: the 'EBITDA - <month>' / 'EBITDA - Combined' tabs. The Slack report is built from the same read.
//   - Manager EBITDA / Person EBITDA: the workbook tabs of the same names, as they are.
// The sheet is the single source; this page keeps no copy beyond a per-tab session cache for instant revisits.

const CACHE_KEY = 'lq_manager_ebitda_v6'
const cacheKey = month => CACHE_KEY + '_' + month
// Newest version on top; EB1 is kept exactly as it was sent up to 30 Nov.
const REPORT_VERSIONS = [EBITDA_MANAGER_VERSION_V2].concat(EBITDA_MANAGER_VERSIONS)
const DEFAULT_MONTHS = [{ key: 'combined', label: 'Combined' }, { key: 'oct', label: 'October' }, { key: 'nov', label: 'November' }, { key: 'dec', label: 'December' }]
const VIEWS = [
  { key: 'report', label: 'Team report', hint: 'The report as sent to Slack' },
  { key: 'manager', label: 'Manager EBITDA', hint: 'Every manager, month by month' },
  { key: 'person', label: 'Person EBITDA', hint: 'Every person, month by month' },
]

async function postView(body) {
  const r = await fetch('/api/send-report?type=ebitda_manager_view', { method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.ok) throw new Error(d.error || 'Could not read the sheet')
  return d
}

// ---------- formatting ----------
const isBlank = v => v === undefined || v === null || v === ''
const isNum = v => typeof v === 'number' && isFinite(v)
const fmtNum = v => {
  if (!isNum(v)) return isBlank(v) ? '' : String(v)
  const r = Math.round(v)
  return r === 0 ? '0' : r.toLocaleString('en-IN') // never "-0"
}
const fmtShort = v => {
  if (!isNum(v)) return '-'
  const a = Math.abs(v), s = v < 0 ? '-' : ''
  if (a >= 1e7) return s + '₹' + (a / 1e7).toFixed(2) + ' Cr'
  if (a >= 1e5) return s + '₹' + (a / 1e5).toFixed(1) + ' L'
  return s + '₹' + Math.round(a).toLocaleString('en-IN')
}
const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
const isEbitdaHead = h => /ebitda/i.test(norm(h))
// Sheet notes point at sheet rows ("the October moves table is at row 160"); meaningless on this page.
const stripSheetRefs = s => norm(s).replace(/\s*\|\s*hover the title for definitions/gi, '').replace(/\s*\(tab [^)]*\)/gi, '').replace(/[^.]*\b(?:at|in) rows? \d+[^.]*\.\s*/gi, '').replace(/[^.]*\btab itself[^.]*\.\s*/gi, '').trim()

// ---------- one table for every view ----------
// Styles that must apply to many cells (hover, sticky shadows) live in one injected stylesheet.
const TABLE_CSS = `
.ebt { position: relative; }
.ebt table { border-collapse: separate; border-spacing: 0; font-size: 12.5px; width: max-content; min-width: 100%; font-variant-numeric: tabular-nums; }
.ebt th, .ebt td { white-space: nowrap; }
.ebt tbody tr:hover > td:not(.ebt-e) { background-color: color-mix(in srgb, var(--card) 93%, #1C9FD4) !important; }
.ebt tbody tr.ebt-muted > td { color: #94A3B8 !important; }
.ebt tbody tr.ebt-muted > td.ebt-e { background: var(--card) !important; }
.ebt tbody tr.ebt-muted .ebt-pill { filter: grayscale(1); opacity: .8; }
.ebt .ebt-sl { border-right: 0.5px solid transparent; }
.ebt[data-l="1"] .ebt-sl { box-shadow: 10px 0 12px -10px rgba(15,23,42,0.35); border-right-color: var(--border, #E2E8F0); }
.ebt .ebt-sr0 { border-left: 0.5px solid var(--border, #E2E8F0); }
.ebt[data-r="1"] .ebt-sr0 { box-shadow: -10px 0 12px -10px rgba(15,23,42,0.35); }
.ebt th.ebt-sort { cursor: pointer; user-select: none; }
.ebt tr.ebt-click { cursor: pointer; }
.ebt thead th { position: relative; }
.ebt .ebt-rz { position: absolute; top: 0; right: 0; width: 8px; height: 100%; cursor: col-resize; z-index: 2; }
.ebt .ebt-rz::after { content: ''; position: absolute; top: 25%; bottom: 25%; right: 3px; width: 2px; border-radius: 2px; background: transparent; }
.ebt th:hover .ebt-rz::after { background: #CBD5E1; }
.ebt .ebt-rz:hover::after { background: #1C9FD4 !important; }
.ebt tr.ebt-click > td.ebt-sl { color: #1F3C84; text-decoration: underline; text-decoration-color: rgba(31,60,132,0.25); text-underline-offset: 3px; }
.ebt tr.ebt-click:hover > td.ebt-sl { text-decoration-color: #1F3C84; }
.ebt tr.ebt-click:focus-visible { outline: 2px solid #1C9FD4; outline-offset: -2px; }
.ebt th.ebt-sort:hover { color: #1F3C84 !important; }
.ebt-note { display: inline-block; max-width: 280px; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
.ebt-chip { padding: 5px 11px; font-size: 12px; font-weight: 700; border: 0.5px solid var(--border, #E2E8F0); background: var(--card); color: #64748B; cursor: pointer; border-radius: 999px; font-family: inherit; }
.ebt-chip:hover { color: #1F3C84; border-color: #1C9FD4; }
.ebt-chip[aria-pressed="true"] { background: #1F3C84; color: #fff; border-color: #1F3C84; }
.ebt-tab { position: relative; padding: 10px 2px 11px; margin-right: 22px; font-size: 13px; font-weight: 700; border: none; background: none; cursor: pointer; color: #64748B; font-family: inherit; }
.ebt-tab:hover { color: #1F3C84; }
.ebt-tab[aria-selected="true"] { color: #1F3C84; }
.ebt-tab[aria-selected="true"]::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 2px; background: #1F3C84; }
.ebt-jump { font-size: 11.5px; font-weight: 700; color: #1C9FD4; background: none; border: none; cursor: pointer; padding: 2px 0; font-family: inherit; }
.ebt-jump:hover { text-decoration: underline; }
`
function useTableCss() {
  useEffect(() => {
    if (document.getElementById('ebt-css')) return
    const el = document.createElement('style')
    el.id = 'ebt-css'
    el.textContent = TABLE_CSS
    document.head.appendChild(el)
  }, [])
}

const PIN_W = 132 // width of each right-pinned (EBITDA) column
const PIN_W_NARROW = 104
const useNarrow = () => {
  const q = '(max-width: 640px)'
  const [n, setN] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const on = () => setN(m.matches)
    m.addEventListener ? m.addEventListener('change', on) : m.addListener(on)
    return () => (m.removeEventListener ? m.removeEventListener('change', on) : m.removeListener(on))
  }, [])
  return n
}
const tint = (v, strong) => {
  if (!isNum(v) || Math.round(v) === 0) return 'var(--card)'
  return 'color-mix(in srgb, var(--card) ' + (strong ? 86 : 91) + '%, ' + (v < 0 ? '#EF4444' : '#4CAE6F') + ')'
}
const STATUS_PILL = s => {
  const t = norm(s)
  if (!t) return null
  const tone = /^not active/i.test(t) ? ['#F1F5F9', '#64748B'] : /senior manager/i.test(t) ? ['#E8EEFA', '#1F3C84'] : /not in team count/i.test(t) ? ['#E6F6F7', '#167E86'] : ['#E9F6EE', '#2F8F55']
  return <span className="ebt-pill" style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: tone[0], color: tone[1] }}>{t}</span>
}

/**
 * columns: [{ i, label, kind: 'name'|'text'|'num'|'ebitda'|'status'|'note'|'muted', group, groupStart, pin }]
 * rows:    arrays (source rows). topRows / bottomRows: [{ cells, label, tone }] drawn bold, never sorted.
 */
function DataTable({ columns, rows, topRows = [], bottomRows = [], sortable, groups, rowMuted, rowTitle, fill, maxHeight, emptyText, resetKey, onRowClick, canClick }) {
  useTableCss()
  const narrow = useNarrow()
  const pinW = narrow ? PIN_W_NARROW : PIN_W
  const box = useRef(null)
  const head = useRef(null)
  const topRefs = useRef([])
  const [tops, setTops] = useState([])
  const [edge, setEdge] = useState({ l: false, r: false })
  const [sort, setSort] = useState(null)
  const [widths, setWidths] = useState({}) // column source index -> px, set by dragging a header's right edge
  const startResize = (e, c) => {
    e.preventDefault(); e.stopPropagation()
    const th = e.currentTarget.parentElement
    const x0 = e.clientX, w0 = th.getBoundingClientRect().width
    const move = ev => setWidths(w => ({ ...w, [c.i]: Math.max(70, Math.min(900, Math.round(w0 + ev.clientX - x0))) }))
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.style.cursor = '' }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up); document.body.style.cursor = 'col-resize'
  }
  const fitColumn = (e, c) => {
    e.preventDefault(); e.stopPropagation()
    // Longest text in this column, measured with the table's own font.
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.font = '400 12.5px ' + FONT
    const all = rows.concat(topRows.map(r => r.cells))
    const longest = all.reduce((a, r) => Math.max(a, ctx.measureText(isBlank(r[c.i]) ? '' : String(r[c.i])).width), ctx.measureText(String(c.label).toUpperCase()).width)
    setWidths(w => (w[c.i] ? { ...w, [c.i]: undefined } : { ...w, [c.i]: Math.min(900, Math.ceil(longest) + 28) }))
  }
  const measure = useCallback(() => {
    const el = box.current
    if (!el) return
    const l = el.scrollLeft > 1
    const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setEdge(e => (e.l === l && e.r === r ? e : { l, r }))
  }, [])
  useEffect(() => {
    measure()
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, columns.length, rows.length])
  // In a scrolling table the TOTAL (and Shown) rows stay just under the header.
  useLayoutEffect(() => {
    if (!fill || !head.current) return
    let y = head.current.offsetHeight
    const next = topRows.map((_, k) => { const t = y; const el = topRefs.current[k]; y += el ? el.offsetHeight : 36; return t })
    setTops(prev => (prev.length === next.length && prev.every((v, k) => v === next[k]) ? prev : next))
  })

  const pinned = columns.filter(c => c.pin)
  const rightOf = c => (pinned.length - 1 - pinned.indexOf(c)) * pinW

  // A new sort or filter starts at the top of the list, not wherever the last one was scrolled to.
  useEffect(() => { if (box.current) box.current.scrollTop = 0 }, [sort, resetKey])

  const sorted = useMemo(() => {
    if (!sort) return rows
    const { i, dir } = sort
    return rows.slice().sort((a, b) => {
      const x = a[i], y = b[i]
      const bx = isBlank(x), by = isBlank(y)
      if (bx || by) return bx === by ? 0 : bx ? 1 : -1 // blanks always last
      if (isNum(x) && isNum(y)) return dir * (x - y)
      return dir * String(x).localeCompare(String(y))
    })
  }, [rows, sort])
  const clickSort = c => {
    if (!sortable) return
    setSort(s => (s && s.i === c.i ? (s.dir === -1 ? { i: c.i, dir: 1 } : null) : { i: c.i, dir: c.kind === 'name' || c.kind === 'text' ? 1 : -1 }))
  }

  const headBase = { padding: '9px 10px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: C.muted, borderBottom: '1px solid ' + C.border, background: 'var(--card)' }
  const stickyFor = (c, isHead) => {
    if (widths[c.i] && !c.pin) return { width: widths[c.i], minWidth: widths[c.i], maxWidth: widths[c.i], overflow: 'hidden', textOverflow: 'ellipsis', ...(c.kind === 'name' ? { position: 'sticky', left: 0, zIndex: isHead ? 5 : 2 } : {}) }
    if (c.kind === 'name') return { position: 'sticky', left: 0, zIndex: isHead ? 5 : 2, minWidth: narrow ? 140 : 170, maxWidth: narrow ? 150 : 260, overflow: 'hidden', textOverflow: 'ellipsis' }
    if (c.pin) return { position: 'sticky', right: rightOf(c), zIndex: isHead ? 5 : 2, width: pinW, minWidth: pinW, maxWidth: pinW }
    return {}
  }
  const classFor = c => [c.kind === 'name' ? 'ebt-sl' : '', c.pin && pinned.indexOf(c) === 0 ? 'ebt-sr0' : '', c.kind === 'ebitda' ? 'ebt-e' : ''].filter(Boolean).join(' ')
  const groupLine = c => (c.groupStart ? { borderLeft: '1px solid ' + C.border } : {})

  const cell = (c, v, strong) => {
    const num = isNum(v)
    const zero = num && Math.round(v) === 0
    const st = {
      padding: '8px 10px', borderBottom: '0.5px solid ' + C.border, textAlign: num || c.kind === 'num' || c.kind === 'ebitda' ? 'right' : 'left',
      fontWeight: strong || c.kind === 'name' || (c.kind === 'ebitda' && !zero) ? 700 : 400,
      color: c.kind === 'ebitda' && num && !zero ? (v < 0 ? '#B91C1C' : '#2F8F55') : zero || c.kind === 'muted' ? C.muted : C.text,
      background: c.kind === 'ebitda' ? tint(v, strong) : strong ? 'var(--bg2)' : 'var(--card)',
      ...groupLine(c), ...stickyFor(c, false),
    }
    let content
    if (c.kind === 'status') content = STATUS_PILL(v)
    else if (c.kind === 'note' || c.kind === 'muted') content = <span className="ebt-note" style={widths[c.i] ? { maxWidth: widths[c.i] - 20 } : undefined} title={isBlank(v) ? '' : String(v)}>{isBlank(v) ? '' : String(v)}</span>
    else content = num ? fmtNum(v) : isBlank(v) ? '' : String(v)
    if (c.kind === 'name') return <td key={c.i} className={classFor(c)} style={st} title={isBlank(v) ? '' : String(v)}>{content}</td>
    return <td key={c.i} className={classFor(c)} style={st}>{content}</td>
  }
  const fixedRow = (r, k, top) => (
    <tr key={k} className="ebt-fixed" ref={top != null ? el => { topRefs.current[top] = el } : undefined}>
      {columns.map(c => {
        const td = cell(c, c.kind === 'name' && r.label != null ? r.label : r.cells[c.i], true)
        if (top == null || !fill || tops[top] == null) return td
        const sticky = c.kind === 'name' || c.pin
        return React.cloneElement(td, { style: { ...td.props.style, position: 'sticky', top: tops[top], zIndex: sticky ? 4 : 3, borderBottom: '1px solid ' + C.border } })
      })}
    </tr>
  )

  const groupCells = []
  // The name column and each pinned column get a band cell of their own, so their sticky band cell lines up.
  if (groups) columns.forEach(c => {
    const last = groupCells[groupCells.length - 1]
    const own = c.kind === 'name' || c.pin || c.groupStart
    if (last && !own && last.c.kind !== 'name' && !last.c.pin && last.label === (c.group || '')) last.span++
    else groupCells.push({ label: c.group || '', span: 1, c })
  })
  // A pinned column repeats its month band (it must stay labelled while scrolling), so the band just before it with
  // the same name drops its label instead of showing it twice.
  groupCells.forEach((g, k) => { if (g.c.pin && g.label) groupCells.slice(0, k).forEach(x => { if (!x.c.pin && x.label === g.label) x.label = '' }) })

  return (
    <div ref={box} className="ebt" data-l={edge.l ? '1' : '0'} data-r={edge.r ? '1' : '0'} onScroll={measure}
      style={{ overflow: 'auto', border: '0.5px solid ' + C.border, borderRadius: 10, background: 'var(--card)', ...(fill ? { flex: 1, minHeight: 320 } : {}), ...(maxHeight ? { maxHeight } : {}) }}>
      <table>
        <thead ref={head} style={{ position: 'sticky', top: 0, zIndex: 6 }}>
          {groups && (
            <tr>
              {groupCells.map((g, k) => (
                <th key={k} colSpan={g.span} title={g.c.groupTitle || undefined} className={g.c.kind === 'name' ? 'ebt-sl' : g.c.pin && pinned.indexOf(g.c) === 0 ? 'ebt-sr0' : ''}
                  style={{ ...headBase, padding: '7px 10px', color: '#1F3C84', fontWeight: 800, textAlign: 'center', borderBottom: '0.5px solid ' + C.border, ...(k && g.label ? { borderLeft: '1px solid ' + C.border } : {}), ...(g.c.kind === 'name' ? { position: 'sticky', left: 0, zIndex: 6 } : {}), ...(g.c.pin && g.span === 1 ? { position: 'sticky', right: rightOf(g.c), zIndex: 6 } : {}) }}>
                  {g.label}
                </th>
              ))}
            </tr>
          )}
          <tr>
            {columns.map(c => {
              const active = sort && sort.i === c.i
              return (
                <th key={c.i} className={[classFor(c), sortable ? 'ebt-sort' : ''].join(' ')} onClick={() => clickSort(c)} title={c.title || (sortable ? 'Click to sort' : undefined)}
                  aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
                  style={{ ...headBase, textAlign: c.kind === 'num' || c.kind === 'ebitda' ? 'right' : 'left', color: active ? '#1F3C84' : C.muted, ...groupLine(c), ...stickyFor(c, true) }}>
                  {c.label}{active ? (sort.dir === -1 ? ' ↓' : ' ↑') : ''}
                  {!c.pin && <span className="ebt-rz" title="Drag to resize; double-click to fit the text" onMouseDown={e => startResize(e, c)} onDoubleClick={e => fitColumn(e, c)} onClick={e => e.stopPropagation()} />}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {topRows.map((r, k) => fixedRow(r, 't' + k, k))}
          {sorted.map((r, ri) => (
            <tr key={ri} className={[rowMuted && rowMuted(r) ? 'ebt-muted' : '', onRowClick && (!canClick || canClick(r)) ? 'ebt-click' : ''].join(' ')}
              title={onRowClick && (!canClick || canClick(r)) ? 'Click to see the coaches' : rowTitle ? rowTitle(r) : undefined}
              onClick={onRowClick && (!canClick || canClick(r)) ? () => onRowClick(r) : undefined}
              onKeyDown={onRowClick && (!canClick || canClick(r)) ? e => { if (e.key === 'Enter') onRowClick(r) } : undefined}
              tabIndex={onRowClick && (!canClick || canClick(r)) ? 0 : undefined}>
              {columns.map(c => cell(c, r[c.i], false))}
            </tr>
          ))}
          {!sorted.length && (
            <tr><td colSpan={columns.length} style={{ padding: '28px 12px', textAlign: 'center', color: C.muted, fontSize: 12.5 }}>{emptyText || 'Nothing to show'}</td></tr>
          )}
          {bottomRows.map((r, k) => fixedRow(r, 'b' + k))}
        </tbody>
      </table>
    </div>
  )
}

// A section box. Tall tables must show in full, so it never clips.
const Section = React.forwardRef(({ title, meta, children }, ref) => (
  <section ref={ref} style={{ background: 'var(--card)', border: '0.5px solid ' + C.border, borderRadius: 12, padding: '14px 16px 16px', boxShadow: '0 1px 4px rgba(15,23,42,0.04)', flexShrink: 0, scrollMarginTop: 12 }}>
    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
      <h2 style={{ fontSize: 13.5, fontWeight: 800, color: C.text, margin: 0 }}>{title}</h2>
      {meta ? <span style={{ fontSize: 11.5, color: C.muted }}>{meta}</span> : null}
    </div>
    {children}
  </section>
))

// Column list for a sheet table: first column is the name; EBITDA columns are pinned right (always visible).
const SHORT_HEAD = { 'team size (incl. manager)': 'Team', 'team size': 'Team' }
function sheetColumns(header, opts = {}) {
  const cols = header.map((h, i) => {
    const n = norm(h)
    const key = n.toLowerCase()
    if (opts.skip && opts.skip.includes(key)) return null
    const kind = i === 0 ? 'name' : isEbitdaHead(n) ? 'ebitda' : key === 'managers' ? 'muted' : 'num'
    return { i, label: SHORT_HEAD[key] || n, title: SHORT_HEAD[key] ? n : undefined, kind, pin: kind === 'ebitda' }
  }).filter(Boolean)
  // Text columns (e.g. "Managers") right after the name, so the pinned EBITDA columns stay last.
  return cols.filter(c => c.kind === 'name').concat(cols.filter(c => c.kind === 'muted'), cols.filter(c => c.kind === 'num'), cols.filter(c => c.kind === 'ebitda'))
}


// Combined view: add each month's revenue / cost / EBITDA beside the combined figures. Every month after the first comes
// from its own tab (matched by row name); the first month is Combined minus the later months, so the October moves stay
// included. later = [{ label, find(row) -> that month's row or null, header }], oldest first, without the first month.
const shortMonth = l => norm(l).slice(0, 3)
function withMonthColumns(header, rows, firstLabel, later) {
  const h = header.map(x => norm(x).toLowerCase())
  const last = later[later.length - 1]
  const iRev = h.indexOf('total revenue'), iCost = h.indexOf('total cost')
  const iLastE = h.indexOf('ebitda ' + norm(last.label).toLowerCase()), iComb = h.indexOf('ebitda combined')
  if (iRev < 0 || iCost < 0 || iLastE < 0 || iComb < 0) return null
  const idx = later.map(m => { const lh = (m.header || []).map(x => norm(x).toLowerCase()); return { rev: lh.indexOf('total revenue'), cost: lh.indexOf('total cost'), e: lh.indexOf('ebitda') } })
  if (idx.some(x => x.rev < 0 || x.cost < 0)) return null
  const keep = header.map((_, i) => i).filter(i => i !== iLastE && i !== iComb)
  const labels = [firstLabel].concat(later.map(m => m.label))
  const head = keep.map(i => header[i])
    .concat(...labels.map(l => [shortMonth(l) + ' revenue', shortMonth(l) + ' cost']))
    .concat(labels.map(l => 'EBITDA ' + l), ['EBITDA Combined'])
  const num = v => (isNum(v) ? v : 0)
  const map = r => {
    if (!r) return r
    const per = later.map((m, k) => {
      const L = m.find(r), x = idx[k]
      const rev = L ? num(L[x.rev]) : 0, cost = L ? num(L[x.cost]) : 0
      const e = k === later.length - 1 && isNum(r[iLastE]) ? r[iLastE] : L && x.e >= 0 ? num(L[x.e]) : rev - cost
      return { rev, cost, e }
    })
    const sum = k => per.reduce((a, m) => a + m[k], 0)
    const first = { rev: num(r[iRev]) - sum('rev'), cost: num(r[iCost]) - sum('cost'), e: num(r[iComb]) - sum('e') }
    const all = [first].concat(per)
    return keep.map(i => r[i]).concat(...all.map(m => [m.rev, m.cost]), all.map(m => m.e), [r[iComb]])
  }
  return { header: head, rows: rows.map(map), map }
}
const byName = rows => { const m = new Map(); (rows || []).forEach(r => m.set(norm(r[0]).toLowerCase(), r)); return r => m.get(norm(r[0]).toLowerCase()) || null }

// ---------- Team report view ----------
function ReportView({ data, error, month, onPick }) {
  const sheet = data.sheet || {}
  // Each month's own tables (oldest first). Older server answers only carried the latest month (latestSheet).
  const monthSheets = month === 'combined' ? (data.monthSheets || (data.latestSheet ? [data.latestSheet] : [])) : []
  const monthList = (data.months || DEFAULT_MONTHS).filter(m => m.key !== 'combined')
  const firstLabel = monthList.length > 1 ? monthList[0].label : ''
  // Later months (all but the first) from their own tabs; the first month = Combined minus these.
  const laterSheets = monthSheets.filter(ms => ms && norm(ms.label) !== norm(firstLabel))
  // table(header, rows, part, totalRow) -> what DataTable draws. part(sheet) -> { rows, header, total } for one month.
  const table = (header, rows, part, totalRow) => {
    if (laterSheets.length && firstLabel) {
      const parts = laterSheets.map(ms => ({ label: ms.label, p: part(ms) || {} }))
      if (parts.every(x => x.p.header)) {
        const aug = withMonthColumns(header, rows, firstLabel, parts.map(x => ({ label: x.label, header: x.p.header, find: byName(x.p.rows) })))
        if (aug) {
          const tot = totalRow ? withMonthColumns(header, [totalRow], firstLabel, parts.map(x => ({ label: x.label, header: x.p.header, find: () => x.p.total || null }))) : null
          return { header: aug.header, rows: aug.rows, total: tot ? tot.rows[0] : null }
        }
      }
    }
    return { header, rows, total: totalRow || null }
  }
  const refs = useRef({})
  const sections = []
  const add = (key, label) => { sections.push({ key, label }); return el => { refs.current[key] = el } }

  const cons = sheet.consolidated
  const consTotal = cons && cons.rows.find(r => /^total$/i.test(norm(r[0])))
  const h = cons ? cons.header.map(x => norm(x).toLowerCase()) : []
  const col = name => h.indexOf(name)
  const eIdx = cons ? cons.header.map((x, i) => (isEbitdaHead(x) ? i : -1)).filter(i => i >= 0) : []
  const totals = data.totals || {}
  const summary = (sheet.summary || []).map(stripSheetRefs).filter(Boolean)

  const kpis = consTotal ? [
    { label: 'Total revenue', value: fmtShort(consTotal[col('total revenue')]) },
    { label: 'Total cost', value: fmtShort(consTotal[col('total cost')]) },
    ...(() => {
      // Combined: one EBITDA card per month, then EBITDA Combined (first month = Combined minus the later months).
      if (!laterSheets.length || eIdx.length !== 2) return eIdx.map(i => ({ label: norm(cons.header[i]), value: fmtShort(consTotal[i]) }))
      const tot = ms => { const c = ms.consolidated; const r = c && c.rows.find(x => /^total$/i.test(norm(x[0]))); const ci = c ? c.header.map(x => norm(x).toLowerCase()).indexOf('ebitda') : -1; return r && ci >= 0 && isNum(r[ci]) ? r[ci] : 0 }
      const later = laterSheets.map(ms => ({ label: ms.label, v: tot(ms) }))
      const first = consTotal[eIdx[1]] - later.reduce((a, x) => a + x.v, 0)
      return [{ label: 'EBITDA ' + firstLabel, value: fmtShort(first) }].concat(later.map(x => ({ label: 'EBITDA ' + x.label, value: fmtShort(x.v) })), [{ label: norm(cons.header[eIdx[1]]), value: fmtShort(consTotal[eIdx[1]]) }])
    })(),
    { label: 'In profit', value: totals.managers ? totals.profit + ' of ' + totals.managers : '-' },
  ] : []

  const teams = (sheet.teams || []).filter(t => t.rows && t.rows.length)
  const sm = sheet.seniorManagers && sheet.seniorManagers.rows.length ? sheet.seniorManagers : null
  const recon = sheet.recon
  const reconLabels = ['', 'Report tables', 'Team Mapping', 'Difference']
  const reconOk = recon && recon.rows.every(r => !isNum(r[3]) || Math.abs(r[3]) < 1)

  const node = (
    <>
      {cons && (
        <Section ref={add('teams', 'Teams')} title="Team-wise view" meta={cons.rows.length - (consTotal ? 1 : 0) + ' teams'}>
          {(() => {
            const t = table(cons.header, cons.rows.filter(r => r !== consTotal), ms => { const c = ms.consolidated; return c ? { rows: c.rows, header: c.header, total: c.rows.find(r => /^total$/i.test(norm(r[0]))) } : null }, consTotal)
            return <DataTable columns={sheetColumns(t.header)} rows={t.rows} bottomRows={t.total ? [{ cells: t.total, label: 'Total' }] : []} />
          })()}
        </Section>
      )}
      {sm && (
        <Section ref={add('sm', 'Senior managers')} title={sm.title} meta={sm.rows.length + ' senior managers'}>
          {(() => {
            const t = table(sm.header, sm.rows, ms => { const x = ms.seniorManagers; return x ? { rows: x.rows, header: x.header, total: x.titleRow } : null }, sm.titleRow.map((v, i) => (norm(sm.header[i]).toLowerCase() === 'managers' ? '' : v)))
            const mi = sm.header.map(x => norm(x).toLowerCase()).indexOf('managers')
            const mgrsOf = name => { const src = sm.rows.find(r => norm(r[0]) === name); return src && mi >= 0 ? String(src[mi] || '').split(',').map(norm).filter(Boolean) : [] }
            return <DataTable sortable columns={sheetColumns(t.header)} rows={t.rows} bottomRows={t.total ? [{ cells: t.total, label: 'Total' }] : []}
              onRowClick={onPick ? r => { const n = norm(r[0]); onPick({ title: n, managers: mgrsOf(n).length ? mgrsOf(n) : [n], kindLabel: 'Senior manager' }) } : undefined} />
          })()}
        </Section>
      )}
      {teams.map(t => (
        <Section key={t.key} ref={add('team_' + t.key, t.key)} title={t.title} meta={t.rows.length + (t.rows.length === 1 ? ' manager' : ' managers')}>
          {(() => {
            const tb = table(t.header, t.rows, ms => { const x = (ms.teams || []).find(y => y.key === t.key); return x ? { rows: x.rows, header: x.header, total: x.titleRow } : null }, t.titleRow && t.titleRow.length ? t.titleRow : null)
            return <DataTable sortable columns={sheetColumns(tb.header)} rows={tb.rows} bottomRows={tb.total ? [{ cells: tb.total, label: 'Total' }] : []}
              onRowClick={onPick ? r => onPick({ title: norm(r[0]), managers: [norm(r[0])], kindLabel: 'Manager, ' + t.key + ' team' }) : undefined} />
          })()}
        </Section>
      ))}
      {sheet.difference && sheet.difference.rows.length > 0 && (
        <Section ref={add('diff', 'Not in a team')} title={sheet.difference.title} meta={sheet.difference.rows.length + (sheet.difference.rows.length === 1 ? ' person' : ' people')}>
          {(() => {
            const t = table(sheet.difference.header, sheet.difference.rows, ms => { const x = ms.difference; return x ? { rows: x.rows, header: x.header } : null }, null)
            return <DataTable columns={sheetColumns(t.header)} rows={t.rows} />
          })()}
        </Section>
      )}
      {recon && (
        <Section ref={add('check', 'Check')} title="Check against Team Mapping" meta={reconOk ? 'All differences are zero' : 'Some differences are not zero'}>
          <DataTable
            columns={[{ i: 0, label: 'Line', kind: 'name' }, { i: 1, label: reconLabels[1], kind: 'num' }, { i: 2, label: reconLabels[2], kind: 'num' }, { i: 3, label: reconLabels[3], kind: 'num' }]}
            rows={recon.rows.map(r => [r[0], r[1], r[2], isNum(r[3]) && Math.abs(r[3]) < 1 ? 0 : r[3]])} />
        </Section>
      )}
    </>
  )

  const jump = key => { const el = refs.current[key]; if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div style={{ padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12 }}>
          {'Could not refresh just now (' + error + '). Showing the last read.'}
        </div>
      )}
      {kpis.length > 0 && (
        <div className="lq-kpi-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(' + kpis.length + ', minmax(0, 1fr))', gap: 12 }}>
          {kpis.map(k => <KPICard key={k.label} label={k.label} value={k.value} sub={k.label === 'In profit' ? 'EBITDA above zero' : (data.dateLabel ? 'As on ' + data.dateLabel : undefined)} />)}
        </div>
      )}
      {summary.length > 0 && <div style={{ fontSize: 12.5, color: C.muted, lineHeight: 1.55, maxWidth: 1100 }}>{summary.join(' ')}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11, color: C.muted, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase' }}>Jump to</span>
        {sections.map(s => <button key={s.key} className="ebt-jump" onClick={() => jump(s.key)}>{s.label}</button>)}
      </div>
      {node}
    </div>
  )
}

// ---------- Manager EBITDA / Person EBITDA views ----------
// The workbook tabs: rows 1-3 notes, 4 month band, 5 header, 6 total, 7+ rows. Columns blank everywhere (December until
// the sheet moves to December) are hidden.
function gridModel(grid, kind) {
  const band = grid[3] || [], header = grid[4] || [], total = grid[5] || []
  const body = grid.slice(6).filter(r => r && !isBlank(r[0]))
  const width = Math.max(header.length, total.length, ...body.map(r => r.length))
  const bandOf = []
  let cur = ''
  for (let c = 0; c < width; c++) { if (!isBlank(band[c])) cur = norm(band[c]); bandOf[c] = cur }
  const columns = []
  let lastGroup = null
  for (let c = 0; c < width; c++) {
    const head = norm(header[c])
    if (!head) continue
    if (c > 0 && !body.some(r => !isBlank(r[c])) && isBlank(total[c])) continue
    const k = head.toLowerCase()
    const kind = c === 0 ? 'name' : isEbitdaHead(head) ? 'ebitda' : k.startsWith('status') ? 'status' : k === 'note' ? 'note' : k === 'email' ? 'muted' : body.some(r => isNum(r[c])) ? 'num' : 'text'
    const group = c === 0 ? '' : bandOf[c].replace(/\s*\(.*\)\s*$/, '') // "Combined (Oct + Nov + Dec)" -> "Combined"
    columns.push({ i: c, label: head, kind, group, groupTitle: c === 0 ? '' : bandOf[c], groupStart: c > 0 && group !== lastGroup && !!group })
    lastGroup = group
  }
  // Pin the last EBITDA column (Combined) to the right.
  const lastE = [...columns].reverse().find(c => c.kind === 'ebitda')
  if (lastE) lastE.pin = true
  const pinned = lastE ? [lastE] : []
  const ordered = columns.filter(c => !c.pin).concat(pinned)
  const idx = name => columns.findIndex(c => c.label.toLowerCase() === name)
  return { columns: ordered, body, total, header, bandOf, statusCol: idx('status (now)') >= 0 ? columns[idx('status (now)')].i : -1, categoryCol: idx('category') >= 0 ? columns[idx('category')].i : -1, managerCol: kind === 'person' && idx('manager') >= 0 ? columns[idx('manager')].i : -1 }
}

function csvOf(columns, rows) {
  const esc = v => { const s = isBlank(v) ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }
  const head = columns.map(c => esc((c.group ? c.group + ' - ' : '') + c.label)).join(',')
  return [head].concat(rows.map(r => columns.map(c => esc(isNum(r[c.i]) ? Math.round(r[c.i]) : r[c.i])).join(','))).join('\n')
}

function TabView({ kind, reloadToken, onMeta, onPick }) {
  const key = 'lq_manager_ebitda_tab_v2_' + kind
  const cached = getSession(key)
  const [d, setD] = useState(cached ? cached.data : null)
  const [err, setErr] = useState(null)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [cat, setCat] = useState('all')
  const [mgr, setMgr] = useState('all')
  const searchRef = useRef(null)
  const reqId = useRef(0)

  const load = useCallback(async () => {
    const id = ++reqId.current
    onMeta && onMeta({ busy: true })
    try {
      const x = await postView({ view: kind })
      if (id !== reqId.current) return
      setD(x); setErr(null); setSession(key, x)
      onMeta && onMeta({ busy: false, readAt: x.readAt })
    } catch (e) {
      if (id !== reqId.current) return
      setErr(e.message || String(e))
      onMeta && onMeta({ busy: false })
    }
  }, [kind, key, onMeta])
  useEffect(() => { if (d && onMeta) onMeta({ readAt: d.readAt }) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load, reloadToken])

  // "/" focuses the search box; Esc clears it.
  useEffect(() => {
    const onKey = e => {
      if (e.key === '/' && document.activeElement && !/input|textarea/i.test(document.activeElement.tagName)) { e.preventDefault(); searchRef.current && searchRef.current.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const grid = (d && d.grid) || []
  const m = useMemo(() => (grid.length > 6 ? gridModel(grid, kind) : null), [grid, kind])
  const ql = q.trim().toLowerCase()
  const categories = useMemo(() => (m && m.categoryCol >= 0 ? [...new Set(m.body.map(r => norm(r[m.categoryCol])).filter(Boolean))].sort() : []), [m])
  const managers = useMemo(() => (m && m.managerCol >= 0 ? [...new Set(m.body.map(r => norm(r[m.managerCol])).filter(Boolean))].sort((a, b) => a.localeCompare(b)) : []), [m])

  const special = r => /^\(/.test(norm(r[0])) // "(not in a manager's team)": always at the bottom
  const filtered = useMemo(() => {
    if (!m) return []
    return m.body.filter(r => {
      if (special(r)) return false
      if (status !== 'all' && m.statusCol >= 0) {
        const s = norm(r[m.statusCol]).toLowerCase()
        if (status === 'active' && !s.startsWith('active')) return false
        if (status === 'inactive' && !s.startsWith('not active')) return false
      }
      if (cat !== 'all' && m.categoryCol >= 0 && norm(r[m.categoryCol]) !== cat) return false
      if (mgr !== 'all' && m.managerCol >= 0 && norm(r[m.managerCol]) !== mgr) return false
      if (ql && !r.some(v => String(isBlank(v) ? '' : v).toLowerCase().includes(ql))) return false
      return true
    })
  }, [m, status, cat, mgr, ql])
  const specials = m ? m.body.filter(special) : []
  const filtering = !!ql || status !== 'all' || cat !== 'all' || mgr !== 'all'

  // Latest month's team-size column (Manager view): a manager with no team now is shown muted.
  const sizeNow = useMemo(() => {
    if (!m || kind !== 'manager') return -1
    const sizes = m.columns.filter(c => /^team size$/i.test(c.label))
    const months = sizes.filter(c => !/combined/i.test(c.group))
    return months.length ? months[months.length - 1].i : -1
  }, [m, kind])
  const rowMuted = r => (kind === 'person' ? m.statusCol >= 0 && /^not active/i.test(norm(r[m.statusCol])) : sizeNow >= 0 && (!isNum(r[sizeNow]) || r[sizeNow] === 0))
  const rowTitle = r => (kind === 'manager' && rowMuted(r) ? 'No team this month' : undefined)

  const shownRow = useMemo(() => {
    if (!m || !filtering) return null
    const cells = []
    m.columns.forEach(c => { if (c.kind === 'num' || c.kind === 'ebitda') cells[c.i] = filtered.reduce((a, r) => a + (isNum(r[c.i]) ? r[c.i] : 0), 0) })
    return { cells, label: 'Shown (' + filtered.length + ')' }
  }, [m, filtering, filtered])

  const download = () => {
    if (!m) return
    const rows = [m.total].concat(filtered, specials)
    const blob = new Blob([csvOf(m.columns, rows)], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = (kind === 'person' ? 'person-ebitda' : 'manager-ebitda') + '-' + new Date().toISOString().slice(0, 10) + '.csv'
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const clear = () => { setQ(''); setStatus('all'); setCat('all'); setMgr('all') }

  if (!m) {
    return err
      ? <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12.5, maxWidth: 560 }}>{'Could not read the sheet: ' + err} <Button size="sm" onClick={load}>Try again</Button></div>
      : <DashboardSkeleton />
  }
  const noun = kind === 'person' ? 'people' : 'managers'
  const note = norm(grid[1] && grid[1][0])
  const check = norm(grid[2] && grid[2][0]).replace(/^Check against the EBITDA tabs \(difference should be 0\):\s*/i, '')
  const checkOk = /October 0\b/.test(check) && /November 0\b/.test(check)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1, minHeight: 0 }}>
      {err && <div style={{ padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12 }}>{'Could not refresh just now (' + err + '). Showing the last read.'}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ position: 'relative' }}>
          <input ref={searchRef} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setQ('') }}
            placeholder={kind === 'person' ? 'Search name, manager, email, note' : 'Search manager'} aria-label="Search"
            style={{ padding: '7px 30px 7px 12px', fontSize: 12.5, borderRadius: 8, border: '0.5px solid ' + C.border, background: 'var(--card)', color: C.text, fontFamily: FONT, width: 250, maxWidth: '100%', boxSizing: 'border-box', outline: 'none' }} />
          {q ? <button onClick={() => setQ('')} aria-label="Clear search" style={{ position: 'absolute', right: 6, top: 5, border: 'none', background: 'none', cursor: 'pointer', color: C.muted, fontSize: 14, lineHeight: 1 }}>×</button>
            : <span style={{ position: 'absolute', right: 9, top: 7, fontSize: 10.5, color: C.muted, border: '0.5px solid ' + C.border, borderRadius: 4, padding: '0 4px' }}>/</span>}
        </div>
        {m.statusCol >= 0 && (
          <div style={{ display: 'flex', gap: 6 }} role="group" aria-label="Status">
            {[['all', 'All'], ['active', 'Active'], ['inactive', 'Not active']].map(([k, l]) => <button key={k} className="ebt-chip" aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>)}
          </div>
        )}
        {categories.length > 1 && (
          <Dropdown minWidth={140} value={cat} onChange={setCat} options={[{ value: 'all', label: 'All categories' }].concat(categories.map(c => ({ value: c, label: c })))} />
        )}
        {managers.length > 1 && (
          <Dropdown minWidth={170} value={mgr} onChange={setMgr} options={[{ value: 'all', label: 'All managers' }].concat(managers.map(c => ({ value: c, label: c })))} />
        )}
        {filtering && <button className="ebt-jump" onClick={clear}>Clear filters</button>}
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 11.5, color: C.muted }}>{filtering ? filtered.length + ' of ' + (m.body.length - specials.length) + ' ' + noun : (m.body.length - specials.length) + ' ' + noun}</span>
        <Button size="sm" variant="secondary" onClick={download}>Download CSV</Button>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: checkOk ? '#2F8F55' : '#B91C1C', fontWeight: 600 }}>
        <span aria-hidden>{checkOk ? '✓' : '!'}</span>
        <span>{'Matches the EBITDA tabs: ' + check}</span>
        {note ? <span title={note} style={{ color: C.muted, fontWeight: 400, cursor: 'help', borderBottom: '1px dotted ' + C.muted, whiteSpace: 'nowrap' }}>How this is built</span> : null}
      </div>
      <DataTable fill sortable groups columns={m.columns} rows={filtered}
        topRows={[{ cells: m.total }].concat(shownRow ? [shownRow] : [])} bottomRows={specials.map(r => ({ cells: r }))}
        rowMuted={rowMuted} rowTitle={rowTitle} emptyText={'No ' + noun + ' match these filters'} resetKey={[ql, status, cat, mgr].join('|')}
        onRowClick={kind === 'manager' && onPick ? r => onPick({ title: norm(r[0]), managers: [norm(r[0])], row: r, columns: m.columns, kindLabel: 'Manager' }) : undefined} />
    </div>
  )
}


// ---------- Coaches pop-up: a manager's (or senior manager's) people, month by month ----------
// Built from the Person EBITDA tab. A person shows a month only if they were in one of these managers' teams that
// month (Team (Oct) / Team (Nov) column, "(Rev. Adj.)" and "(counted under)" included); Combined = those months added.
const teamOf = v => norm(v).replace(/\s*\((rev\. adj\.|counted under)\)\s*$/i, '').toLowerCase()
function CoachesModal({ pick, onClose }) {
  useTableCss()
  const key = 'lq_manager_ebitda_tab_v2_person'
  const cached = getSession(key)
  const [d, setD] = useState(cached ? cached.data : null)
  const [err, setErr] = useState(null)
  useEffect(() => {
    let live = true
    if (!d) postView({ view: 'person' }).then(x => { if (live) { setD(x); setSession(key, x) } }).catch(e => live && setErr(e.message || String(e)))
    return () => { live = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const closeRef = useRef(null)
  useEffect(() => { closeRef.current && closeRef.current.focus() }, [])

  const view = useMemo(() => {
    const grid = (d && d.grid) || []
    if (grid.length <= 6) return null
    const m = gridModel(grid, 'person')
    const want = new Set(pick.managers.map(x => norm(x).toLowerCase()))
    const groupsOf = [...new Set(m.columns.map(c => c.group).filter(g => g && !/^combined/i.test(g)))]
    const teamCol = g => m.columns.find(c => c.group === g && /^team/i.test(c.label))
    const comb = m.columns.filter(c => /^combined/i.test(c.group))
    const rows = []
    const counts = {}
    m.body.forEach(r => {
      if (/^\(/.test(norm(r[0]))) return
      const inMonth = {}
      groupsOf.forEach(g => { const tc = teamCol(g); inMonth[g] = !!(tc && want.has(teamOf(r[tc.i]))) })
      if (!groupsOf.some(g => inMonth[g])) return
      const out = r.slice()
      groupsOf.forEach(g => {
        if (!inMonth[g]) m.columns.forEach(c => { if (c.group === g && c.kind !== 'text') out[c.i] = '' })
        else { const tc = teamCol(g); const t = norm(r[tc.i]); if (!/\((rev\. adj\.|counted under)\)/i.test(t)) counts[g] = (counts[g] || 0) + 1 }
      })
      comb.forEach(c => {
        const same = m.columns.filter(x => x.label === c.label && groupsOf.includes(x.group) && inMonth[x.group])
        out[c.i] = same.reduce((a, x) => a + (isNum(r[x.i]) ? r[x.i] : 0), 0)
      })
      rows.push(out)
    })
    const columns = m.columns.filter(c => !/^(manager|email)$/i.test(c.label))
    const total = []
    columns.forEach(c => { if (c.kind === 'num' || c.kind === 'ebitda') total[c.i] = rows.reduce((a, r) => a + (isNum(r[c.i]) ? r[c.i] : 0), 0) })
    // Check against the manager's own row (Manager EBITDA view only).
    const checks = []
    if (pick.row && pick.columns) {
      groupsOf.forEach(g => {
        const mc = pick.columns.find(c => c.group === g && c.kind === 'ebitda')
        const pc = columns.find(c => c.group === g && c.kind === 'ebitda')
        if (mc && pc && isNum(pick.row[mc.i])) checks.push({ g, ok: Math.abs((total[pc.i] || 0) - pick.row[mc.i]) < 2 })
      })
    }
    return { columns, rows, total, counts, groupsOf, checks, statusCol: m.statusCol }
  }, [d, pick])

  const sub = view ? view.groupsOf.map(g => g + ': ' + (view.counts[g] || 0) + (view.counts[g] === 1 ? ' person' : ' people')).join('   |   ') : ''
  return (
    <div role="dialog" aria-modal="true" aria-label={'Coaches of ' + pick.title} onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()}
        style={{ background: 'var(--card)', borderRadius: 14, width: 'min(1240px, 96vw)', height: 'min(82vh, 900px)', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(15,23,42,0.28)', overflow: 'hidden', fontFamily: FONT }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, padding: '16px 20px 12px', borderBottom: '0.5px solid ' + C.border }}>
          <div style={{ minWidth: 0 }}>
            <p style={{ fontSize: 10.5, color: C.muted, margin: 0, letterSpacing: '0.05em', textTransform: 'uppercase' }}>{pick.kindLabel || 'Team'}</p>
            <h2 style={{ fontSize: 17, fontWeight: 800, color: C.text, margin: '2px 0 4px' }}>{pick.title}</h2>
            <div style={{ fontSize: 12, color: C.muted }}>{pick.managers.length > 1 ? 'Managers: ' + pick.managers.join(', ') + '. ' : ''}{sub}</div>
          </div>
          <button ref={closeRef} onClick={onClose} aria-label="Close" style={{ border: '0.5px solid ' + C.border, background: 'var(--card)', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', color: C.muted, fontSize: 16, lineHeight: 1, flexShrink: 0 }}>×</button>
        </div>
        <div style={{ flex: 1, minHeight: 0, padding: '12px 20px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {err ? <div style={{ padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12 }}>{'Could not read the Person EBITDA tab: ' + err}</div>
            : !view ? <DashboardSkeleton />
              : (
                <>
                  <div style={{ fontSize: 11.5, color: C.muted }}>
                    {'Each person shows only the months they were in this team. Combined = those months added.'}
                    {view.checks.length ? ' ' + view.checks.map(c => c.g + (c.ok ? ' matches the manager row' : ' differs from the manager row')).join(', ') + '.' : ''}
                    {view.checks.some(c => /oct/i.test(c.g)) ? ' The manager row’s Combined can also include October rows moved from managers who left.' : ''}
                  </div>
                  <DataTable fill sortable groups columns={view.columns} rows={view.rows}
                    topRows={[{ cells: view.total, label: 'Total (' + view.rows.length + (view.rows.length === 1 ? ' person)' : ' people)') }]}
                    rowMuted={r => view.statusCol >= 0 && /^not active/i.test(norm(r[view.statusCol]))}
                    emptyText="No people found for this team in the Person EBITDA tab" />
                </>
              )}
        </div>
      </div>
    </div>
  )
}

// ---------- page ----------
export default function ManagerEbitdaDashboard() {
  const [params, setParams] = useSearchParams()
  const view = VIEWS.some(v => v.key === params.get('view')) ? params.get('view') : 'report'
  const month = DEFAULT_MONTHS.some(m => m.key === params.get('month')) ? params.get('month') : 'combined'
  const setUrl = useCallback(patch => {
    const next = new URLSearchParams(params)
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)))
    setParams(next, { replace: true })
  }, [params, setParams])
  const setView = v => setUrl({ view: v === 'report' ? null : v })
  const setMonth = mo => setUrl({ month: mo === 'combined' ? null : mo })

  const cached = getSession(cacheKey(month))
  const [data, setData] = useState(cached ? cached.data : null)
  const [loading, setLoading] = useState(!cached)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState(null)
  const [slackOpen, setSlackOpen] = useState(false)
  const [slackData, setSlackData] = useState(null)
  const [preparing, setPreparing] = useState(false)
  const [slackErr, setSlackErr] = useState(null)
  const [tabMeta, setTabMeta] = useState({})
  const [reloadToken, setReloadToken] = useState(0)
  const [pick, setPick] = useState(null)
  const closePick = useCallback(() => setPick(null), [])
  const reqId = useRef(0)
  useTableCss()

  const load = useCallback(async quiet => {
    const id = ++reqId.current
    if (quiet) setRefreshing(true)
    try {
      const d = await postView({ month, pictures: false }) // tables only; pictures are drawn when sending
      if (id !== reqId.current) return null // a newer request (another month) owns the screen
      setData(d); setError(null); setSession(cacheKey(month), d)
      return d
    } catch (e) {
      if (id === reqId.current) setError(e.message || String(e))
      return null
    } finally {
      if (id === reqId.current) { setLoading(false); setRefreshing(false) }
    }
  }, [month])

  // Switching the month shows its last read straight away (or a skeleton the first time), then re-reads the sheet.
  useEffect(() => {
    const c = getSession(cacheKey(month))
    setData(c ? c.data : null); setLoading(!c); setError(null)
    load(!!c)
  }, [load]) // eslint-disable-line react-hooks/exhaustive-deps

  const onMeta = useCallback(m => setTabMeta(prev => ({ ...prev, ...m })), [])

  // Send to Slack always re-reads the sheet (with the thread pictures) first, so a send can never use a stale read.
  const openSlack = async () => {
    setPreparing(true); setSlackErr(null)
    try {
      const d = await postView({ month })
      setSlackData(d); setData(d); setError(null); setSlackOpen(true) // the page shows this same fresh read
    } catch (e) {
      setSlackErr(e.message || String(e))
    } finally {
      setPreparing(false)
    }
  }
  const buildContext = useCallback(() => ({ messages: (slackData && slackData.messages) || [], messagesNov: (slackData && slackData.messagesNov) || null }), [slackData])
  const captureFiles = useCallback(async () => ({ pngBase64: null, pixelRatio: null, csv: null }), [])

  const isReport = view === 'report'
  const readAt = isReport ? (data && data.readAt) : tabMeta.readAt
  const busy = isReport ? refreshing || loading : !!tabMeta.busy
  const refresh = () => (isReport ? load(true) : setReloadToken(t => t + 1))
  const months = (data && data.months) || DEFAULT_MONTHS

  return (
    <div className="lq-page-shell" style={{ display: 'flex', height: '100vh', overflow: 'hidden', background: C.bg, fontFamily: FONT }}>
      <Sidebar />
      <div style={{ margin: '12px 14px 0', borderRadius: 14, border: '1px solid #EEF1F6', boxShadow: '0 1px 3px rgba(31,60,132,0.06)', flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0, background: C.bg }}>
        <div style={{ background: 'var(--card)', borderBottom: '0.5px solid ' + C.border, padding: '10px 24px 0', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', minHeight: 44 }}>
            <div>
              <p style={{ fontSize: 10.5, color: C.muted, margin: 0, letterSpacing: '0.05em', textTransform: 'uppercase' }}>B2C / Manager EBITDA</p>
              <h1 style={{ fontSize: 18, fontWeight: 800, color: C.text, margin: '2px 0 0', letterSpacing: '-0.4px' }}>Manager EBITDA</h1>
            </div>
            <div className="lq-header-controls" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, color: C.muted, whiteSpace: 'nowrap' }} aria-live="polite">
                {busy ? 'Reading the sheet…' : readAt ? 'Read from sheet at ' + new Date(readAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : ''}
              </span>
              <Button onClick={refresh} disabled={busy} size="sm">{busy ? 'Refreshing' : 'Refresh'}</Button>
              {isReport && <Button size="sm" variant="secondary" onClick={openSlack} disabled={!data || preparing} icon={<SlackIcon size={13} />}>{preparing ? 'Preparing…' : 'Send to Slack'}</Button>}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginTop: 6 }}>
            <div role="tablist" aria-label="View" style={{ display: 'flex' }}>
              {VIEWS.map(v => <button key={v.key} role="tab" className="ebt-tab" aria-selected={view === v.key} title={v.hint} onClick={() => setView(v.key)}>{v.label}</button>)}
            </div>
            {isReport && (
              <div style={{ display: 'flex', gap: 6, paddingBottom: 8 }} role="group" aria-label="Month">
                {months.map(mo => <button key={mo.key} className="ebt-chip" aria-pressed={month === mo.key} onClick={() => setMonth(mo.key)}>{mo.label}</button>)}
              </div>
            )}
          </div>
        </div>

        {pick && <CoachesModal pick={pick} onClose={closePick} />}
        <SlackReportPanel
          open={slackOpen}
          onClose={() => setSlackOpen(false)}
          versions={REPORT_VERSIONS}
          buildContext={buildContext}
          captureFiles={captureFiles}
          dashboardId="ceo_b2c_manager_ebitda"
          filename="manager-ebitda"
          rowCount={(slackData && slackData.totals && slackData.totals.managers) || 0}
        />
        {slackErr && (
          <div style={{ margin: '10px 20px 0', padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12 }}>
            {'Could not prepare the Slack report (' + slackErr + '). Nothing was sent.'}
          </div>
        )}

        {isReport ? (
          <div style={{ flex: 1, overflow: 'auto', padding: 20 }}>
            {loading && !data ? <DashboardSkeleton />
              : !data ? (
                <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12.5, maxWidth: 560 }}>
                  {"Couldn't load Manager EBITDA: " + error} <Button size="sm" onClick={() => load(false)}>Try again</Button>
                </div>
              ) : <ReportView data={data} error={error} month={month} onPick={setPick} />}
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, padding: '16px 20px 16px', display: 'flex', flexDirection: 'column', overflow: 'auto' }}>
            <TabView key={view} kind={view} reloadToken={reloadToken} onMeta={onMeta} onPick={setPick} />
          </div>
        )}
      </div>
    </div>
  )
}
