// Reading the snapshot files that the Overall and Apps sync workflows write
// (2026-12-12). Files are served only through Quantum's own server
// (/api/crm-leads?source=snapshot, signed-in users with page access), never
// from a public link. Each file is gzipped JSON: { v: 2, version, cols, rows }.

export function monthKeysBetween(since, until) {
  const out = []
  if (!since || !until) return out
  let y = +since.slice(0, 4), m = +since.slice(5, 7)
  const ey = +until.slice(0, 4), em = +until.slice(5, 7)
  while (y < ey || (y === ey && m <= em)) {
    out.push(y + '-' + String(m).padStart(2, '0'))
    if (++m === 13) { y++; m = 1 }
  }
  return out
}

// ArrayBuffer (gzipped or plain JSON) -> object. Throws on corrupt data.
export async function gunzipJson(buf) {
  const b = new Uint8Array(buf)
  if (b[0] === 0x1f && b[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unzip files')
    const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))
    return JSON.parse(await new Response(stream).text())
  }
  return JSON.parse(new TextDecoder().decode(b))
}

// Rows of one file as objects. When the file has a lead_date_iso column it is used
// for the inclusive since/until filter and left out of the output (the live read
// never returns it). sources: exact Source match; empty or 'All' means no filter.
export function rowsFromFile(file, { since, until, sources } = {}) {
  if (!file || file.v !== 2 || !Array.isArray(file.cols) || !Array.isArray(file.rows)) throw new Error('Not a snapshot file')
  const cols = file.cols
  const iso = cols.indexOf('lead_date_iso')
  const src = cols.indexOf('Source')
  const list = (sources || []).filter(s => s && s !== 'All')
  const want = list.length ? new Set(list) : null
  const out = []
  for (const a of file.rows) {
    if (iso >= 0 && (since || until)) {
      const d = a[iso]
      if (!d || (since && d < since) || (until && d > until)) continue
    }
    if (want && (src < 0 || !want.has(a[src]))) continue
    const o = {}
    for (let i = 0; i < cols.length; i++) if (i !== iso) o[cols[i]] = a[i]
    out.push(o)
  }
  return out
}

async function readWithProgress(res, onBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer()
    onBytes(buf.byteLength)
    return buf
  }
  const reader = res.body.getReader()
  const chunks = []
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value); n += value.length; onBytes(value.length)
  }
  const out = new Uint8Array(n)
  let o = 0
  for (const c of chunks) { out.set(c, o); o += c.length }
  return out.buffer
}

// Downloads every part of a snapshot. Returns { versions: { part: stamp }, files:
// [{ part, buf, file }] } or null when the server says the files are not current, a
// part fails, or a file carries a different stamp than the server promised.
// An abort is re-thrown so the caller can tell "cancelled" from "failed".
const snapshotBase = kind => '/api/crm-leads?source=snapshot&kind=' + encodeURIComponent(kind)
const initFor = signal => (signal ? { credentials: 'include', signal } : { credentials: 'include' })

// Asks only whether the files are current (no download). Returns the manifest
// { fresh: true, parts: { part: { bytes, version } } } or null. Aborts are re-thrown.
export async function fetchSnapshotManifest(kind, parts, { signal, fetchImpl, links = false } = {}) {
  const f = fetchImpl || ((...a) => fetch(...a))
  try {
    const mr = await f(snapshotBase(kind) + '&parts=' + encodeURIComponent(parts.join(',')) + (links ? '&links=1' : ''), initFor(signal))
    if (!mr.ok) return null
    const m = await mr.json()
    if (!m || !m.fresh || !m.parts || parts.some(p => !m.parts[p] || !m.parts[p].version)) return null
    return m
  } catch (e) {
    if (e && e.name === 'AbortError') throw e
    return null
  }
}

export async function fetchSnapshot(kind, parts, { signal, onProgress, fetchImpl } = {}) {
  const f = fetchImpl || ((...a) => fetch(...a))
  const base = snapshotBase(kind)
  const init = initFor(signal)
  try {
    const m = await fetchSnapshotManifest(kind, parts, { signal, fetchImpl: f, links: true })
    if (!m) return null
    const total = parts.reduce((a, p) => a + ((m.parts[p] && m.parts[p].bytes) || 0), 0)
    let got = 0
    const tick = n => {
      got += n
      if (onProgress) onProgress(total > 0 ? Math.min(1, got / total) : 0)
    }
    const viaQuantum = (part, want) => f(base + '&part=' + encodeURIComponent(part) + '&version=' + encodeURIComponent(want), init)
    const files = await Promise.all(parts.map(async part => {
      const want = m.parts[part].version
      const load = async r => {
        if (!r.ok) throw new Error('part ' + part + ' ' + r.status)
        let n = 0
        const buf = await readWithProgress(r, k => { n += k; tick(k) })
        const file = await gunzipJson(buf)
        if (!file || file.version !== want) { tick(-n); throw new Error('part ' + part + ' version mismatch') }
        return { part, buf, file }
      }
      // Apps parts come with a 60-second storage link; no cookies go to that host.
      // If the link fails for any reason, the part is fetched through Quantum instead.
      const url = m.parts[part].url
      if (url) {
        try {
          return await load(await f(url, { ...(init || {}), credentials: 'omit' }))
        } catch (e) {
          if (e && e.name === 'AbortError') throw e
        }
      }
      return load(await viaQuantum(part, want))
    }))
    if (onProgress) onProgress(1)
    return { versions: Object.fromEntries(parts.map(p => [p, m.parts[p].version])), files }
  } catch (e) {
    if (e && e.name === 'AbortError') throw e
    return null
  }
}
