// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { gzipSync } from 'node:zlib'
import { monthKeysBetween, rowsFromFile, gunzipJson } from '../../src/lib/snapshotRows.js'

const overallFile = {
  v: 2, version: 'V1',
  cols: ['lead_date', 'Source', 'Total Leads Generated', 'lead_date_iso'],
  rows: [
    ['31-Oct-2026', 'Facebook', 5, '2026-10-31'],
    ['01-Nov-2026', 'Facebook', 3, '2026-11-01'],
    ['15-Nov-2026', 'Google', 0, '2026-11-15'],
    ['30-Nov-2026', 'Google', 7, '2026-11-30'],
    ['01-Dec-2026', 'Organic', 2, '2026-12-01'],
  ],
}

describe('monthKeysBetween', () => {
  it('lists every calendar month, both ends included', () => {
    expect(monthKeysBetween('2026-11-05', '2027-02-01')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
  })
  it('handles a single month and a reversed range', () => {
    expect(monthKeysBetween('2026-11-01', '2026-11-30')).toEqual(['2026-11'])
    expect(monthKeysBetween('2026-12-01', '2026-11-01')).toEqual([])
  })
})

describe('rowsFromFile', () => {
  it('keeps rows inside the date range, inclusive, and drops lead_date_iso', () => {
    const out = rowsFromFile(overallFile, { since: '2026-11-01', until: '2026-11-30' })
    expect(out.map(r => r.lead_date)).toEqual(['01-Nov-2026', '15-Nov-2026', '30-Nov-2026'])
    expect(out[0]).toEqual({ lead_date: '01-Nov-2026', Source: 'Facebook', 'Total Leads Generated': 3 })
  })
  it('filters by Source exactly, and ignores an "All" entry', () => {
    expect(rowsFromFile(overallFile, { since: '2026-10-01', until: '2026-12-31', sources: ['Google'] }).length).toBe(2)
    expect(rowsFromFile(overallFile, { since: '2026-10-01', until: '2026-12-31', sources: ['All'] }).length).toBe(5)
    expect(rowsFromFile(overallFile, { since: '2026-10-01', until: '2026-12-31', sources: ['google'] }).length).toBe(0)
  })
  it('returns every row when there is no date column (Apps files)', () => {
    const apps = { v: 2, version: 'V', cols: ['user_id_uuid', 'source'], rows: [['a', 'Facebook'], ['b', null]] }
    expect(rowsFromFile(apps)).toEqual([{ user_id_uuid: 'a', source: 'Facebook' }, { user_id_uuid: 'b', source: null }])
  })
  it('keeps very long text and zero / negative numbers untouched', () => {
    const long = 'x'.repeat(5000)
    const f = { v: 2, version: 'V', cols: ['name', 'n'], rows: [[long, -3], ['', 0]] }
    expect(rowsFromFile(f)).toEqual([{ name: long, n: -3 }, { name: '', n: 0 }])
  })
  it('throws on a file that is not a version-2 snapshot', () => {
    expect(() => rowsFromFile({ v: 1, cols: [], rows: [] })).toThrow()
    expect(() => rowsFromFile(null)).toThrow()
    expect(() => rowsFromFile({ v: 2, cols: 'x', rows: [] })).toThrow()
  })
})

describe('gunzipJson', () => {
  it('reads gzipped JSON', async () => {
    const buf = gzipSync(Buffer.from(JSON.stringify({ a: 1 })))
    expect(await gunzipJson(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length))).toEqual({ a: 1 })
  })
  it('also reads plain JSON (a browser may already have decoded it)', async () => {
    const buf = new TextEncoder().encode('{"b":2}').buffer
    expect(await gunzipJson(buf)).toEqual({ b: 2 })
  })
  it('rejects corrupt data', async () => {
    await expect(gunzipJson(new Uint8Array([0x1f, 0x8b, 1, 2, 3]).buffer)).rejects.toThrow()
  })
})
