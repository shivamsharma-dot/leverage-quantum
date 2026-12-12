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
