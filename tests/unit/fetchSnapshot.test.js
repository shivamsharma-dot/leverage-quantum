// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { gzipSync } from 'node:zlib'
import { fetchSnapshot } from '../../src/lib/snapshotRows.js'

const V = 'V1'
const gz = obj => { const b = gzipSync(Buffer.from(JSON.stringify(obj))); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }
const file = p => ({ v: 2, version: V, cols: ['p'], rows: [[p]] })
function makeFetch({ manifest, files = {}, fail = {} }) {
  return vi.fn(async url => {
    const u = new URL(url, 'https://q.test')
    if (!u.searchParams.get('part')) return { ok: true, status: 200, json: async () => manifest }
    const p = u.searchParams.get('part')
    if (fail[p]) return { ok: false, status: fail[p], body: null, arrayBuffer: async () => new ArrayBuffer(0) }
    const buf = files[p]
    return { ok: true, status: 200, headers: { get: () => null }, body: null, arrayBuffer: async () => buf }
  })
}

describe('fetchSnapshot', () => {
  it('downloads every part, checks versions and reports progress up to 100%', async () => {
    const manifest = { fresh: true, parts: { a: { bytes: 5, version: V }, b: { bytes: 5, version: V } } }
    const f = makeFetch({ manifest, files: { a: gz(file('a')), b: gz(file('b')) } })
    const seen = []
    const out = await fetchSnapshot('apps', ['a', 'b'], { fetchImpl: f, onProgress: p => seen.push(p) })
    expect(out.versions).toEqual({ a: V, b: V })
    expect(out.files.map(x => x.file.rows[0][0])).toEqual(['a', 'b'])
    expect(out.files.every(x => x.buf instanceof ArrayBuffer)).toBe(true)
    expect(seen[seen.length - 1]).toBe(1)
    expect(seen.every(p => p >= 0 && p <= 1)).toBe(true)
    // asked the server, never a storage URL
    for (const [url] of f.mock.calls) expect(url).toMatch(/^\/api\/crm-leads\?source=snapshot/)
  })
  it('returns null when the server says the files are not fresh', async () => {
    const f = makeFetch({ manifest: { fresh: false, reason: 'stale' } })
    expect(await fetchSnapshot('overall', ['2026-11'], { fetchImpl: f })).toBeNull()
  })
  it('returns null when a part fails or carries a different version', async () => {
    const manifest = { fresh: true, parts: { a: { bytes: 1, version: V }, b: { bytes: 1, version: V } } }
    expect(await fetchSnapshot('apps', ['a', 'b'], { fetchImpl: makeFetch({ manifest, files: { a: gz(file('a')) }, fail: { b: 409 } }) })).toBeNull()
    const wrong = { ...file('b'), version: 'V2' }
    expect(await fetchSnapshot('apps', ['a', 'b'], { fetchImpl: makeFetch({ manifest, files: { a: gz(file('a')), b: gz(wrong) } }) })).toBeNull()
  })
  it('passes an abort through instead of swallowing it', async () => {
    const f = vi.fn(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e })
    await expect(fetchSnapshot('apps', ['a'], { fetchImpl: f })).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('fetchSnapshot with 60-second links', () => {
  const withUrls = parts => ({ fresh: true, parts: Object.fromEntries(parts.map(p => [p, { bytes: 5, version: V, url: 'https://store.test/' + p }])) })
  function linkFetch({ files, direct = {}, proxy = {} }) {
    return vi.fn(async (url, init) => {
      if (url.startsWith('https://store.test/')) {
        const p = url.slice('https://store.test/'.length)
        if (direct[p]) return { ok: false, status: direct[p], body: null, arrayBuffer: async () => new ArrayBuffer(0) }
        return { ok: true, status: 200, headers: { get: () => null }, body: null, arrayBuffer: async () => files[p] }
      }
      const u = new URL(url, 'https://q.test')
      if (!u.searchParams.get('part')) return { ok: true, status: 200, json: async () => withUrls(['a', 'b']) }
      const p = u.searchParams.get('part')
      if (proxy[p]) return { ok: false, status: proxy[p], body: null, arrayBuffer: async () => new ArrayBuffer(0) }
      return { ok: true, status: 200, headers: { get: () => null }, body: null, arrayBuffer: async () => files[p] }
    })
  }
  it('downloads each part from its link and sends no cookies there', async () => {
    const f = linkFetch({ files: { a: gz(file('a')), b: gz(file('b')) } })
    const out = await fetchSnapshot('apps', ['a', 'b'], { fetchImpl: f })
    expect(out.files.map(x => x.file.rows[0][0])).toEqual(['a', 'b'])
    const direct = f.mock.calls.filter(([u]) => u.startsWith('https://store.test/'))
    expect(direct.length).toBe(2)
    expect(direct.every(([, init]) => init && init.credentials === 'omit')).toBe(true)
    expect(f.mock.calls.some(([u]) => /[?&]part=/.test(u))).toBe(false)
  })
  it('falls back to Quantum for a part whose link fails', async () => {
    const f = linkFetch({ files: { a: gz(file('a')), b: gz(file('b')) }, direct: { b: 400 } })
    const out = await fetchSnapshot('apps', ['a', 'b'], { fetchImpl: f })
    expect(out.files.map(x => x.file.rows[0][0])).toEqual(['a', 'b'])
    expect(f.mock.calls.filter(([u]) => /[?&]part=b/.test(u)).length).toBe(1)
  })
  it('returns null when both the link and the fallback fail', async () => {
    const f = linkFetch({ files: { a: gz(file('a')), b: gz(file('b')) }, direct: { b: 400 }, proxy: { b: 409 } })
    expect(await fetchSnapshot('apps', ['a', 'b'], { fetchImpl: f })).toBeNull()
  })
})

describe('which calls ask for links', () => {
  it('fetchSnapshot asks for links; fetchSnapshotManifest does not', async () => {
    const { fetchSnapshotManifest } = await import('../../src/lib/snapshotRows.js')
    const manifest = { fresh: true, parts: { a: { bytes: 5, version: V } } }
    const f1 = makeFetch({ manifest, files: { a: gz(file('a')) } })
    await fetchSnapshot('apps', ['a'], { fetchImpl: f1 })
    expect(f1.mock.calls[0][0]).toMatch(/[?&]links=1(&|$)/)
    const f2 = makeFetch({ manifest })
    await fetchSnapshotManifest('apps', ['a'], { fetchImpl: f2 })
    expect(f2.mock.calls[0][0]).not.toMatch(/links=/)
  })
})
