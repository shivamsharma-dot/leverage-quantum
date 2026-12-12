import { test, expect } from '@playwright/test'
import { gzipSync } from 'node:zlib'

const COLS = ['lead_date', 'month', 'Source', 'Sub_Source', 'campaign_name',
  'Total Leads Generated', 'floor_queued', 'Queued on Futwork Human', 'Queued on Futwork AI', 'Queued on Superbot',
  'Futwork Human QL', 'Futwork AI QL', 'Superbot AI QL', 'Total_Spends', 'Total Apps', 'Total Offers', 'Total Deposits', 'Total RAUs']
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
function monthFile(mk, leadsPerDay) {
  const [y, m] = mk.split('-').map(Number)
  const days = new Date(y, m, 0).getDate()
  const rows = []
  for (let d = 1; d <= days; d++) {
    const iso = mk + '-' + String(d).padStart(2, '0')
    const lead_date = String(d).padStart(2, '0') + '-' + MON[m - 1] + '-' + y
    const vals = [lead_date, FULL[m - 1] + "'" + y, 'Facebook', 'Paid', 'PMX_FB_Test', leadsPerDay, 0, 1, 1, 0, 1, 0, 0, 100, 0, 0, 0, 0]
    rows.push([...vals, iso])
  }
  return gzipSync(Buffer.from(JSON.stringify({ v: 2, version: 'V-' + mk, cols: [...COLS, 'lead_date_iso'], rows })))
}

test('Overall (BigQuery) builds its numbers from the month files served through Quantum', async ({ page }) => {
  const calls = []
  const now = new Date()
  const ym = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
  const thisMonth = ym(now)
  const prev = ym(new Date(now.getFullYear(), now.getMonth() - 1, 1))
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'localhost') { calls.push('EXTERNAL ' + url.host); return route.abort() }
    if (!url.pathname.startsWith('/api/')) return route.continue()
    calls.push(url.pathname + url.search)
    const q = url.searchParams
    const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) })
    if (url.pathname === '/api/auth') return q.get('action') === 'me' ? json({ user: { email: 't@leverageedu.com', name: 'T', role: 'admin' } }) : route.fulfill({ status: 204, body: '' })
    if (q.get('source') === 'snapshot') {
      if (!q.get('part')) {
        const parts = q.get('parts').split(',')
        if (parts.some(p => p !== thisMonth && p !== prev)) return json({ fresh: false, reason: 'missing part' })
        return json({ fresh: true, parts: Object.fromEntries(parts.map(p => [p, { bytes: 500, version: 'V-' + p }])) })
      }
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: monthFile(q.get('part'), 10) })
    }
    if (q.get('mode') === 'overall_bq_bounds') return json({ min: prev + '-01', max: thisMonth + '-28' })
    if (q.get('mode') === 'overall_bq_synced_at') return json({ synced_at: now.toISOString() })
    if (q.get('mode') === 'overall_bq_rows') { calls.push('LIVE ROWS READ'); return json({ rows: [] }) }
    if (q.get('mode') === 'overall_bq_agg_rows') return json({ rows: [] })
    return json({})
  })
  await page.goto('/dashboard/overall-bigquery')
  // Month to date runs through yesterday at 10 leads a day in the test files.
  const daysDone = now.getDate() - 1
  test.skip(daysDone < 1, 'first of the month: no complete day yet')
  await expect(page.locator('body')).toContainText(new RegExp('TOTAL LEADS\\s*' + (daysDone * 10).toLocaleString('en-IN') + '(?!\\d)', 'i'), { timeout: 25000 })
  await expect.poll(() => calls.filter(c => c.includes('source=snapshot') && c.includes('part=')).length, { timeout: 25000 }).toBeGreaterThan(0)
  expect(calls.filter(c => c.startsWith('EXTERNAL') && /supabase/.test(c))).toEqual([])
  expect(calls).not.toContain('LIVE ROWS READ')
})

test('Overall falls back to the live read when the month files are out of date', async ({ page }) => {
  const calls = []
  const now = new Date()
  const ym = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
  const thisMonth = ym(now)
  const prev = ym(new Date(now.getFullYear(), now.getMonth() - 1, 1))
  const daysDone = now.getDate() - 1
  test.skip(daysDone < 1, 'first of the month: no complete day yet')
  const liveRows = []
  for (let d = 1; d <= daysDone; d++) {
    const iso = thisMonth + '-' + String(d).padStart(2, '0')
    const [y, m] = thisMonth.split('-').map(Number)
    liveRows.push({ lead_date: String(d).padStart(2, '0') + '-' + MON[m - 1] + '-' + y, month: FULL[m - 1] + "'" + y, Source: 'Facebook', Sub_Source: 'Paid', campaign_name: 'PMX_FB_Test',
      'Total Leads Generated': 7, floor_queued: 0, 'Queued on Futwork Human': 1, 'Queued on Futwork AI': 1, 'Queued on Superbot': 0,
      'Futwork Human QL': 1, 'Futwork AI QL': 0, 'Superbot AI QL': 0, Total_Spends: 100, 'Total Apps': 0, 'Total Offers': 0, 'Total Deposits': 0, 'Total RAUs': 0, lead_date_iso: iso })
  }
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'localhost') return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const q = url.searchParams
    calls.push(url.search)
    const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) })
    if (url.pathname === '/api/auth') return q.get('action') === 'me' ? json({ user: { email: 't@leverageedu.com', name: 'T', role: 'admin' } }) : route.fulfill({ status: 204, body: '' })
    if (q.get('source') === 'snapshot') return json({ fresh: false, reason: 'stale' })
    if (q.get('mode') === 'overall_bq_bounds') return json({ min: prev + '-01', max: thisMonth + '-28' })
    if (q.get('mode') === 'overall_bq_synced_at') return json({ synced_at: now.toISOString() })
    if (q.get('mode') === 'overall_bq_rows') {
      const since = q.get('since'), until = q.get('until')
      return json({ rows: liveRows.filter(r => r.lead_date_iso >= since && r.lead_date_iso <= until) })
    }
    if (q.get('mode') === 'overall_bq_agg_rows') return json({ rows: [] })
    return json({})
  })
  await page.goto('/dashboard/overall-bigquery')
  await expect(page.locator('body')).toContainText(new RegExp('TOTAL LEADS\\s*' + (daysDone * 7).toLocaleString('en-IN') + '(?!\\d)', 'i'), { timeout: 25000 })
  expect(calls.some(c => c.includes('mode=overall_bq_rows'))).toBe(true)
})
