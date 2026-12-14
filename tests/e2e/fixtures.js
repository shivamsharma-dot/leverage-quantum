import { gzipSync } from 'node:zlib'

export const COLS = ['user_id_uuid', 'destination_country', 'destination_country_group', 'destination_country_original',
  'intake_category', 'intake_date', 'school_name', 'course_name', 'first_app_submitted_at',
  'first_app_month', 'first_app_date', 'prospect_id', 'opportunity_id', 'source', 'vertical',
  'country2', 'futwork_human', 'futwork_ai', 'sub_source', 'opp_first_campaign_name']

// n fake applications per part, with deliberately awkward values (very long school
// name, missing fields) to stress the layout.
export function appsRow(i) {
  return {
    user_id_uuid: 'u' + i, destination_country: i % 2 ? 'UK' : 'Germany', destination_country_group: i % 2 ? 'UK' : 'Germany',
    destination_country_original: null, intake_category: "Sep'2026", intake_date: '2026-09-01',
    school_name: i === 0 ? 'A University With An Extraordinarily Long Official Name That Goes On And On '.repeat(3) : 'School ' + i,
    course_name: null, first_app_submitted_at: '2026-11-0' + (1 + (i % 9)), first_app_month: "Nov'2026", first_app_date: '0' + (1 + (i % 9)) + '-Nov-26',
    prospect_id: 'p' + i, opportunity_id: 'o' + i, source: i % 3 ? 'Facebook' : 'Google', vertical: 'SR',
    country2: null, futwork_human: i % 4 ? null : 'Yes', futwork_ai: null, sub_source: null, opp_first_campaign_name: 'Camp ' + (i % 5),
  }
}
export function partFile(version, rows) {
  return gzipSync(Buffer.from(JSON.stringify({ v: 2, version, cols: COLS, rows: rows.map(r => COLS.map(c => r[c] ?? null)) })))
}

// Installs a fake /api. opts: { me, snapshot: 'fresh' | 'stale', version, perPart, partStatus, sbRows }
export async function fakeApi(page, opts = {}) {
  const calls = []
  const version = opts.version || '2026-12-12T04:01:59.000000+00:00'
  const perPart = opts.perPart ?? 2
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    const STORE = 'tsyekthwthxszmsgqfej.supabase.co'
    const link = url.hostname === STORE && url.pathname.match(/\/storage\/v1\/object\/sign\/quantum-cache\/apps\/(\d)\.json\.gz$/)
    if (link) {
      calls.push('LINK part ' + link[1] + (route.request().headers().cookie ? ' WITH COOKIE' : ''))
      const st = typeof opts.linkStatus === 'function' ? opts.linkStatus() : (opts.linkStatus || 200)
      if (st !== 200) return route.fulfill({ status: st, contentType: 'application/json', body: '{"error":"expired"}' })
      const p = Number(link[1])
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: partFile(version, Array.from({ length: perPart }, (_, k) => appsRow(p * perPart + k))) })
    }
    if (url.hostname !== 'localhost') { calls.push('EXTERNAL ' + url.host); return route.abort() }
    if (!url.pathname.startsWith('/api/')) return route.continue()
    calls.push(url.pathname + url.search)
    const q = url.searchParams
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (url.pathname === '/api/auth') {
      const a = q.get('action')
      if (a === 'me') {
        const r = typeof opts.me === 'function' ? opts.me() : (opts.me || { status: 200 })
        return r.status === 200 ? json({ user: { email: 'test@leverageedu.com', name: 'Test', role: 'admin' } }) : json({ error: 'x' }, r.status)
      }
      return route.fulfill({ status: 204, body: '' })
    }
    if (url.pathname === '/api/crm-leads' && q.get('source') === 'snapshot') {
      const mode = typeof opts.snapshot === 'function' ? opts.snapshot() : (opts.snapshot || 'fresh')
      if (!q.get('part')) {
        if (mode !== 'fresh') return json({ fresh: false, reason: 'stale' })
        const parts = q.get('parts').split(',')
        const withLink = p => (opts.links && q.get('kind') === 'apps') ? { url: 'https://tsyekthwthxszmsgqfej.supabase.co/storage/v1/object/sign/quantum-cache/apps/' + p + '.json.gz?token=t' } : {}
        return json({ fresh: true, parts: Object.fromEntries(parts.map(p => [p, { bytes: 400, version, ...withLink(p) }])) })
      }
      if (opts.partDelayMs) await new Promise(r => setTimeout(r, opts.partDelayMs))
      const st = typeof opts.partStatus === 'function' ? opts.partStatus() : (opts.partStatus || 200)
      if (st !== 200) return json({ fresh: false }, st)
      const p = Number(q.get('part'))
      const rows = Array.from({ length: perPart }, (_, k) => appsRow(p * perPart + k))
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: partFile(version, rows) })
    }
    if (url.pathname === '/api/crm-leads' && q.get('source') === 'sbcache') {
      const params = new URLSearchParams(q.get('q'))
      if ((params.get('select') || '') === 'synced_at') return json([{ synced_at: opts.syncedAt || '2026-12-12T04:01:59+00:00' }])
      const sbStatus = typeof opts.sbStatus === 'function' ? opts.sbStatus() : (opts.sbStatus || 200)
      if (sbStatus !== 200) return json({ error: 'busy' }, sbStatus)
      const and = params.get('and') || ''
      // Only the first shard (no lower bound / first page) returns rows in the fallback.
      if (!and.includes('row_key.gt.') && !and.includes('row_key.gte.')) return json((opts.sbRows || []).map((r, i) => ({ ...r, row_key: '0' + i })))
      return json([])
    }
    if (url.pathname === '/api/preferences') return json({})
    return json({})
  })
  return calls
}

// Waits until the Apps page has saved its browser copy (IndexedDB key apps_feed_copy_v2).
export const waitForAppsCopy = page => page.waitForFunction(() => new Promise(res => {
  const r = indexedDB.open('lq_idb_cache')
  r.onsuccess = () => {
    const db = r.result
    const g = db.transaction('entries').objectStore('entries').get('apps_feed_copy_v2')
    g.onsuccess = () => { db.close(); res(!!g.result) }
    g.onerror = () => { db.close(); res(false) }
  }
  r.onerror = () => res(false)
}), null, { timeout: 15000 })

// Reloads the page without losing its IndexedDB data.
// Playwright's test browser keeps storage in memory only. During a reload every connection to the
// database closes for a moment, and Chrome sometimes throws the in-memory store away in that gap,
// so the reloaded page found no copy (the CI failure of 14 Dec 2026: "Total Applications 0").
// A real browser keeps it on disk, so users are not affected. A second tab on the same site holds
// a connection open across the reload, the way any other open Quantum tab would.
export async function reloadKeepingStorage(page) {
  const holder = await page.context().newPage()
  await holder.goto('/manifest.json')
  await holder.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open('lq_idb_cache')
    r.onsuccess = () => { window.__heldDb = r.result; res() }
    r.onerror = () => rej(r.error)
  }))
  await page.reload()
  return holder
}
