import React, { useState, useEffect, useCallback, useRef } from 'react'
import Sidebar from '../components/Sidebar'
import Button from '../components/Button'
import SlackReportPanel from '../components/SlackReportPanel'
import { SlackIcon } from '../components/icons/BrandIcons'
import { DashboardSkeleton } from '../components/SkeletonLoader'
import { C, FONT } from '../ui/dashboardKit'
import { EBITDA_MANAGER_VERSIONS } from '../lib/ebitdaManagerReportVersion'
import { EBITDA_MANAGER_VERSION_V2 } from '../lib/ebitdaManagerReportVersionV2'
import { getSession, setSession } from '../lib/sessionLoad'

// Manager EBITDA -- the 'EBITDA View' tab of the ops sheet "Manager and SM-level EBITDA", read
// fresh through the service account (api/send-report.mjs, type=ebitda_manager_view). The page and
// the Slack report come from the same read, so they can never disagree. The sheet is the single
// source: this page keeps no copy, and re-reads only on a fresh page load and when Refresh is clicked.

const CACHE_KEY = 'lq_manager_ebitda_v5'
const cacheKey = month => CACHE_KEY + '_' + month
// Newest version on top; EB1 is kept exactly as it was sent up to 30 Nov.
const REPORT_VERSIONS = [EBITDA_MANAGER_VERSION_V2].concat(EBITDA_MANAGER_VERSIONS)
const DEFAULT_MONTHS = [{ key: 'combined', label: 'Combined' }, { key: 'oct', label: 'October' }, { key: 'nov', label: 'November' }]

async function fetchView(month) {
  const r = await fetch('/api/send-report?type=ebitda_manager_view', { method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month }) })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.ok) throw new Error(d.error || 'Failed to read the EBITDA View sheet')
  return d
}

// A plain section box; the shared dashboard Card clips tall tables, these must show in full.
const Card = ({ title, children }) => (
  <div style={{ background: 'var(--card)', border: '0.5px solid ' + C.border, borderRadius: 12, padding: '14px 16px', boxShadow: '0 1px 4px rgba(15,23,42,0.04)', flexShrink: 0 }}>
    <div style={{ fontSize: 13, fontWeight: 800, color: C.text, marginBottom: 10 }}>{title}</div>
    {children}
  </div>
)

const fmtNum = v => {
  if (typeof v !== 'number') return v === undefined || v === null ? '' : String(v)
  return Math.round(v).toLocaleString('en-IN')
}
const isNeg = v => typeof v === 'number' && v < 0

function SheetTable({ header, rows, boldLast, ebitdaCol }) {
  if (!header || !rows) return null
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12.5 }}>
        <thead>
          <tr>
            {header.map((h, i) => (
              <th key={i} style={{ textAlign: i === 0 ? 'left' : 'right', padding: '8px 10px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: C.muted, borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--card)' }}>{String(h)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => {
            const strong = boldLast && ri === rows.length - 1
            return (
              <tr key={ri} style={{ background: strong ? 'var(--bg2)' : undefined }}>
                {r.map((v, ci) => {
                  const neg = isNeg(v)
                  const isE = ebitdaCol != null && ci === ebitdaCol
                  return (
                    <td key={ci} style={{ textAlign: ci === 0 ? 'left' : 'right', padding: '7px 10px', borderBottom: '0.5px solid ' + C.border, whiteSpace: 'nowrap', fontWeight: strong || isE ? 700 : 400, color: isE ? (neg ? '#B91C1C' : '#2F8F55') : C.text }}>
                      {ci === 0 ? String(v) : fmtNum(v)}
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}


// ---- Manager EBITDA and Person EBITDA views: the live workbook's tabs of the same names, as they are ----
// (rows 1-3 notes, 4 month band, 5 header, 6 total, 7+ rows). Columns that are blank everywhere (December until
// the sheet moves to December) are hidden. Search, click a header to sort.
const VIEWS = [{ key: 'report', label: 'Team report' }, { key: 'manager', label: 'Manager EBITDA' }, { key: 'person', label: 'Person EBITDA' }]

async function fetchTab(kind) {
  const r = await fetch('/api/send-report?type=ebitda_manager_view', { method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ view: kind }) })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.ok) throw new Error(d.error || 'Failed to read the sheet')
  return d
}

const isBlank = v => v === undefined || v === null || v === ''

function TabGrid({ grid, kind }) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState(null) // { col, dir }
  const band = grid[3] || []
  const header = grid[4] || []
  const total = grid[5] || []
  const body = grid.slice(6).filter(r => r && !isBlank(r[0]))
  const width = Math.max(header.length, ...body.map(r => r.length), total.length)
  const keep = []
  for (let c = 0; c < width; c++) {
    if (isBlank(header[c])) continue
    const any = c === 0 || body.some(r => !isBlank(r[c])) || !isBlank(total[c])
    if (any) keep.push(c)
  }
  // Month band label per column (carried forward from the band row).
  const bandOf = []
  let cur = ''
  for (let c = 0; c < width; c++) { if (!isBlank(band[c])) cur = String(band[c]); bandOf[c] = cur }
  const isEbitda = c => /ebitda/i.test(String(header[c] || ''))
  const ql = q.trim().toLowerCase()
  let rows = ql ? body.filter(r => r.some(v => String(v === undefined || v === null ? '' : v).toLowerCase().includes(ql))) : body
  if (sort) {
    const { col, dir } = sort
    rows = rows.slice().sort((a, b) => {
      const x = a[col], y = b[col]
      const nx = typeof x === 'number', ny = typeof y === 'number'
      const v = nx && ny ? x - y : nx ? -1 : ny ? 1 : String(x || '').localeCompare(String(y || ''))
      return dir * v
    })
  }
  const clickSort = c => setSort(s => (s && s.col === c ? (s.dir === -1 ? { col: c, dir: 1 } : null) : { col: c, dir: -1 }))
  const groups = []
  keep.forEach(c => { const g = bandOf[c] || ''; const last = groups[groups.length - 1]; if (last && last.label === g) last.span++; else groups.push({ label: g, span: 1 }) })
  const cellStyle = (c, v, strong) => ({
    textAlign: typeof v === 'number' ? 'right' : 'left', padding: '7px 10px', borderBottom: '0.5px solid ' + C.border, whiteSpace: 'nowrap',
    fontWeight: strong || isEbitda(c) ? 700 : 400,
    color: isEbitda(c) && typeof v === 'number' ? (v < 0 ? '#B91C1C' : '#2F8F55') : C.text,
    background: isEbitda(c) && typeof v === 'number' ? (v < 0 ? 'rgba(239,68,68,0.07)' : 'rgba(76,174,111,0.09)') : undefined,
    position: c === 0 ? 'sticky' : undefined, left: c === 0 ? 0 : undefined, zIndex: c === 0 ? 1 : undefined,
  })
  const firstBg = strong => (strong ? 'var(--bg2)' : 'var(--card)')
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={kind === 'person' ? 'Search name, manager, team, email or note' : 'Search manager'}
          style={{ padding: '7px 12px', fontSize: 12.5, borderRadius: 8, border: '0.5px solid ' + C.border, background: 'var(--card)', color: C.text, fontFamily: FONT, minWidth: 280 }} />
        <span style={{ fontSize: 11.5, color: C.muted }}>{rows.length + ' of ' + body.length + (kind === 'person' ? ' people' : ' rows')}{sort ? '  |  sorted by ' + String(header[sort.col]) + (bandOf[sort.col] ? ' (' + bandOf[sort.col] + ')' : '') : ''}</span>
      </div>
      <div style={{ overflow: 'auto', maxHeight: 'calc(100vh - 230px)', border: '0.5px solid ' + C.border, borderRadius: 10, background: 'var(--card)' }}>
        <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12.5, width: 'max-content', minWidth: '100%' }}>
          <thead style={{ position: 'sticky', top: 0, zIndex: 3, background: 'var(--card)' }}>
            <tr>
              {groups.map((g, i) => (
                <th key={i} colSpan={g.span} style={{ padding: '6px 10px', fontSize: 10.5, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: '#1F3C84', borderBottom: '0.5px solid ' + C.border, borderLeft: i ? '1px solid ' + C.border : undefined, textAlign: 'center', background: 'var(--card)' }}>{g.label}</th>
              ))}
            </tr>
            <tr>
              {keep.map(c => (
                <th key={c} onClick={() => clickSort(c)} title="Click to sort"
                  style={{ padding: '8px 10px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: C.muted, borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap', cursor: 'pointer', textAlign: c === 0 ? 'left' : 'right', background: 'var(--card)', position: c === 0 ? 'sticky' : undefined, left: c === 0 ? 0 : undefined, zIndex: c === 0 ? 4 : undefined }}>
                  {String(header[c])}{sort && sort.col === c ? (sort.dir === -1 ? ' ▼' : ' ▲') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {keep.map(c => (
                <td key={c} style={Object.assign(cellStyle(c, total[c], true), { background: c === 0 ? firstBg(true) : 'var(--bg2)' })}>{typeof total[c] === 'number' ? fmtNum(total[c]) : String(isBlank(total[c]) ? '' : total[c])}</td>
              ))}
            </tr>
            {rows.map((r, ri) => (
              <tr key={ri}>
                {keep.map(c => {
                  const v = r[c]
                  const st = cellStyle(c, v, false)
                  if (c === 0) st.background = firstBg(false)
                  return <td key={c} style={st}>{typeof v === 'number' ? fmtNum(v) : String(isBlank(v) ? '' : v)}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function TabView({ kind }) {
  const key = 'lq_manager_ebitda_tab_v1_' + kind
  const cached = getSession(key)
  const [d, setD] = useState(cached ? cached.data : null)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    setBusy(true)
    try { const x = await fetchTab(kind); setD(x); setErr(null); setSession(key, x) } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
  }, [kind, key])
  useEffect(() => { load() }, [load])
  const grid = (d && d.grid) || []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10.5, color: C.muted }}>{d && d.readAt ? 'Read from sheet tab "' + d.tab + '" ' + new Date(d.readAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''}{busy ? '…' : ''}</span>
        <Button size="sm" onClick={load} disabled={busy}>{busy ? 'Refreshing' : 'Refresh'}</Button>
      </div>
      {err && <div style={{ padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12 }}>{'Could not read the sheet: ' + err}</div>}
      {grid[1] && grid[1][0] ? <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.5, maxWidth: 1100 }}>{String(grid[1][0])}</div> : null}
      {grid[2] && grid[2][0] ? <div style={{ fontSize: 12, color: C.text, fontWeight: 600 }}>{String(grid[2][0])}</div> : null}
      {grid.length > 6 ? <TabGrid grid={grid} kind={kind} /> : (!err ? <DashboardSkeleton /> : null)}
    </div>
  )
}

export default function ManagerEbitdaDashboard() {
  const [view, setView] = useState('report')
  const [month, setMonth] = useState('combined')
  const cached = getSession(cacheKey(month))
  const [data, setData] = useState(cached ? cached.data : null)
  const [loading, setLoading] = useState(!cached)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState(null)
  const [slackOpen, setSlackOpen] = useState(false)
  const busy = useRef(false)

  const load = useCallback(async (quiet) => {
    if (busy.current) return null
    busy.current = true
    if (quiet) setRefreshing(true)
    try {
      const d = await fetchView(month)
      setData(d); setError(null); setSession(cacheKey(month), d)
      return d
    } catch (e) {
      setError(e.message || String(e))
      return null
    } finally {
      busy.current = false
      setLoading(false); setRefreshing(false)
    }
  }, [month])

  // Switching the view shows its last read straight away (or the skeleton the first time), then re-reads the sheets.
  useEffect(() => {
    const c = getSession(cacheKey(month))
    setData(c ? c.data : null); setLoading(!c); setError(null)
    load(!!c)
  }, [load]) // eslint-disable-line react-hooks/exhaustive-deps

  const openSlack = () => setSlackOpen(true)

  const monthPicker = (
    <div style={{ display: 'inline-flex', border: '0.5px solid ' + C.border, borderRadius: 8, overflow: 'hidden' }}>
      {((data && data.months) || DEFAULT_MONTHS).map(m => (
        <button key={m.key} onClick={() => setMonth(m.key)} disabled={refreshing && m.key !== month}
          style={{ padding: '6px 12px', fontSize: 12, fontWeight: 700, border: 'none', cursor: 'pointer', fontFamily: FONT, background: month === m.key ? '#1F3C84' : 'var(--card)', color: month === m.key ? '#fff' : C.muted }}>
          {m.label}
        </button>
      ))}
    </div>
  )

  const buildContext = useCallback(() => ({ messages: (data && data.messages) || [], messagesNov: (data && data.messagesNov) || null }), [data])
  const captureFiles = useCallback(async () => ({ pngBase64: null, pixelRatio: null, csv: null }), [])

  const shell = children => (
    <div className="lq-page-shell" style={{ display: 'flex', height: '100vh', overflow: 'hidden', background: C.bg, fontFamily: FONT }}>
      <Sidebar />
      {children}
    </div>
  )

  const viewSwitch = (
    <div style={{ display: 'inline-flex', border: '0.5px solid ' + C.border, borderRadius: 8, overflow: 'hidden' }}>
      {VIEWS.map(v => (
        <button key={v.key} onClick={() => setView(v.key)}
          style={{ padding: '6px 12px', fontSize: 12, fontWeight: 700, border: 'none', cursor: 'pointer', fontFamily: FONT, background: view === v.key ? '#1F3C84' : 'var(--card)', color: view === v.key ? '#fff' : C.muted }}>
          {v.label}
        </button>
      ))}
    </div>
  )

  if (view !== 'report') {
    return shell(
      <div style={{ margin: '12px 14px 0', borderRadius: 14, border: '1px solid #EEF1F6', boxShadow: '0 1px 3px rgba(31,60,132,0.06)', flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}>
        <div style={{ background: 'var(--card)', borderBottom: '0.5px solid ' + C.border, padding: '10px 28px', minHeight: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexShrink: 0, flexWrap: 'wrap' }}>
          <div>
            <p style={{ fontSize: 10.5, color: C.muted, margin: 0, letterSpacing: '0.05em', textTransform: 'uppercase' }}>B2C / Manager EBITDA</p>
            <h1 style={{ fontSize: 18, fontWeight: 800, color: C.text, margin: '2px 0 0', letterSpacing: '-0.4px' }}>{view === 'person' ? 'Person EBITDA' : 'Manager EBITDA by month'}</h1>
          </div>
          <div className="lq-header-controls" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>{viewSwitch}</div>
        </div>
        <div style={{ flex: 1, overflow: 'auto', padding: 20 }}>
          <TabView key={view} kind={view} />
        </div>
      </div>
    )
  }

  if (loading) return shell(<div style={{ flex: 1, overflow: 'auto' }}><DashboardSkeleton /></div>)

  if (!data) {
    return shell(
      <div style={{ flex: 1, overflow: 'auto', padding: 28 }}>
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12.5, maxWidth: 560 }}>
          {"Couldn't load Manager EBITDA: " + error}
        </div>
        <div style={{ marginTop: 12, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>{viewSwitch}{monthPicker}<Button size="sm" onClick={() => load(false)}>Try again</Button></div>
      </div>
    )
  }

  const sheet = data.sheet || {}
  const totals = data.totals || {}
  const readAt = data.readAt ? new Date(data.readAt) : null
  const reconOk = sheet.recon && sheet.recon.rows.every(r => typeof r[r.length - 1] !== 'number' || Math.abs(r[r.length - 1]) < 1)

  return shell(
    <div style={{ margin: '12px 14px 0', borderRadius: 14, border: '1px solid #EEF1F6', boxShadow: '0 1px 3px rgba(31,60,132,0.06)', flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}>
      <div style={{ background: 'var(--card)', borderBottom: '0.5px solid ' + C.border, padding: '10px 28px', minHeight: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexShrink: 0, flexWrap: 'wrap' }}>
        <div>
          <p style={{ fontSize: 10.5, color: C.muted, margin: 0, letterSpacing: '0.05em', textTransform: 'uppercase' }}>B2C / Manager EBITDA</p>
          <h1 style={{ fontSize: 18, fontWeight: 800, color: C.text, margin: '2px 0 0', letterSpacing: '-0.4px' }}>Manager EBITDA</h1>
        </div>
        <div className="lq-header-controls" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {viewSwitch}
          {readAt && <span style={{ fontSize: 10.5, color: C.muted, whiteSpace: 'nowrap' }}>Read from sheet {readAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}{refreshing ? '…' : ''}</span>}
          {monthPicker}
          <Button onClick={() => load(true)} disabled={refreshing} size="sm">{refreshing ? 'Refreshing' : 'Refresh'}</Button>
          <Button size="sm" variant="secondary" onClick={openSlack} icon={<SlackIcon size={13} />}>Send to Slack</Button>
        </div>
      </div>

      <SlackReportPanel
        open={slackOpen}
        onClose={() => setSlackOpen(false)}
        versions={REPORT_VERSIONS}
        buildContext={buildContext}
        captureFiles={captureFiles}
        dashboardId="ceo_b2c_manager_ebitda"
        filename="manager-ebitda"
        rowCount={totals.managers || 0}
      />

      <div style={{ flex: 1, overflow: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {error && (
          <div style={{ padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '0.5px solid #FECACA', color: '#B91C1C', fontSize: 12 }}>
            Could not refresh just now ({error}). Showing the last read.
          </div>
        )}
        {(sheet.summary || []).length > 0 && (
          <div style={{ fontSize: 12.5, color: C.muted, lineHeight: 1.5 }}>
            {data.dateLabel ? <strong style={{ color: C.text }}>{data.dateLabel}. </strong> : null}
            {sheet.summary.join(' ')}
          </div>
        )}

        {sheet.consolidated && (
          <Card title="Team-wise view">
            <SheetTable header={sheet.consolidated.header} rows={sheet.consolidated.rows} boldLast ebitdaCol={sheet.consolidated.header.length - 1} />
          </Card>
        )}

        {sheet.seniorManagers && sheet.seniorManagers.rows.length > 0 && (
          <Card title={sheet.seniorManagers.title}>
            {(() => {
              // Columns follow the sheet header: Combined adds "EBITDA November" before "EBITDA Combined".
              const h = sheet.seniorManagers.header.map(x => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase())
              const mi = h.indexOf('managers')
              const ei = h.indexOf('ebitda combined') >= 0 ? h.indexOf('ebitda combined') : (h.indexOf('ebitda') >= 0 ? h.indexOf('ebitda') : 13)
              return <SheetTable header={sheet.seniorManagers.header} rows={sheet.seniorManagers.rows.concat([sheet.seniorManagers.titleRow.map((v, i) => (i === 0 ? 'Total' : i === mi ? '' : v))])} boldLast ebitdaCol={ei} />
            })()}
          </Card>
        )}

        {(sheet.teams || []).filter(t => t.rows && t.rows.length).map(t => (
          <Card key={t.key} title={t.title}>
            <SheetTable header={t.header} rows={t.rows} ebitdaCol={t.header.length - 1} />
          </Card>
        ))}

        {sheet.difference && sheet.difference.rows.length > 0 && (
          <Card title={sheet.difference.title}>
            <SheetTable header={sheet.difference.header} rows={sheet.difference.rows} ebitdaCol={sheet.difference.header.length - 1} />
          </Card>
        )}

        {sheet.recon && (
          <Card title={'Reconciliation with Team Mapping' + (reconOk ? ' (all zero)' : ' (check)')}>
            <SheetTable header={sheet.recon.header} rows={sheet.recon.rows} />
          </Card>
        )}
      </div>
    </div>
  )
}
