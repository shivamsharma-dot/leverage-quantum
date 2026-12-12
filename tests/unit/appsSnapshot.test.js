// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { gzipSync } from 'node:zlib'
import { fetchSnapshotManifest } from '../../src/lib/snapshotRows.js'
import { packRowsAsPart, rowsFromCopy, APPS_PARTS } from '../../src/lib/appsCache.js'

describe('fetchSnapshotManifest', () => {
  it('returns the manifest when fresh, without downloading any part', async () => {
    const m = { fresh: true, parts: { '0': { bytes: 1, version: 'V' } } }
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => m }))
    expect(await fetchSnapshotManifest('apps', ['0'], { fetchImpl: f })).toEqual(m)
    expect(f).toHaveBeenCalledTimes(1)
    expect(f.mock.calls[0][0]).toMatch(/source=snapshot&kind=apps&parts=0$/)
  })
  it('returns null when not fresh, on HTTP errors and on network errors', async () => {
    expect(await fetchSnapshotManifest('apps', ['0'], { fetchImpl: async () => ({ ok: true, json: async () => ({ fresh: false }) }) })).toBeNull()
    expect(await fetchSnapshotManifest('apps', ['0'], { fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) })).toBeNull()
    expect(await fetchSnapshotManifest('apps', ['0'], { fetchImpl: async () => { throw new TypeError('Failed to fetch') } })).toBeNull()
  })
})

describe('Apps browser copy', () => {
  it('lists the 8 parts', () => {
    expect(APPS_PARTS).toEqual(['0', '1', '2', '3', '4', '5', '6', '7'])
  })
  it('packs rows and reads them back unchanged, including long text, nulls and odd values', async () => {
    const rows = [
      { user_id_uuid: 'a', source: 'Facebook', school_name: 'S'.repeat(3000), futwork_human: null },
      { user_id_uuid: 'b', source: null, school_name: '', futwork_human: 'Yes' },
    ]
    const buf = await packRowsAsPart(rows)
    expect(buf).toBeInstanceOf(ArrayBuffer)
    const back = await rowsFromCopy({ v: 2, ts: Date.now(), parts: [buf] })
    expect(back).toEqual(rows.map(r => ({ ...Object.fromEntries(Object.keys(back[0]).map(k => [k, null])), ...r })))
  })
  it('reads several downloaded parts in order', async () => {
    const part = (v, rows) => { const b = gzipSync(Buffer.from(JSON.stringify({ v: 2, version: v, cols: ['user_id_uuid'], rows }))); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }
    const back = await rowsFromCopy({ v: 2, ts: Date.now(), parts: [part('V', [['a']]), part('V', [['b'], ['c']])] })
    expect(back.map(r => r.user_id_uuid)).toEqual(['a', 'b', 'c'])
  })
  it('rejects a corrupt copy', async () => {
    await expect(rowsFromCopy({ v: 2, ts: Date.now(), parts: [new Uint8Array([0x1f, 0x8b, 0, 1]).buffer] })).rejects.toThrow()
  })
})
