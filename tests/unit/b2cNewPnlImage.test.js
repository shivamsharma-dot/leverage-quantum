import { describe, it, expect } from 'vitest'
import { renderNewPnlPng } from '../../lib/b2cNewPnlImage.mjs'

const rows = [
  { label: 'Revenue', fytd: null, jfm: null, fy: null },
  { label: 'SR', fytd: 20000000, jfm: 8000000, fy: 28000000 },
  { label: 'Total revenue', fytd: 100000000, jfm: 40000000, fy: 140000000 },
  { label: 'People support (tools, devices, Futwork)', fytd: 3000000, jfm: 1000000, fy: 4000000 },
  { label: 'EBITDA', fytd: -15000000, jfm: 2000000, fy: -13000000 },
]

describe('renderNewPnlPng', () => {
  it('returns a PNG', () => {
    const buf = renderNewPnlPng({ configured: true, rows }, { revenueTo: '2026-12-28' })
    expect(Buffer.isBuffer(buf)).toBe(true)
    expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(buf.length).toBeGreaterThan(5000)
  })

  it('throws on a tab with no rows instead of drawing an empty picture', () => {
    expect(() => renderNewPnlPng({ configured: false, rows: [] }, {})).toThrow()
  })
})

describe('renderNewPnlPng with MTD', () => {
  it('draws a wider picture when the MTD column is there', () => {
    const plain = renderNewPnlPng({ configured: true, rows }, { revenueTo: '2026-12-28' })
    const withMtd = renderNewPnlPng({ configured: true, hasMtd: true, rows: rows.map(r => ({ ...r, mtd: r.fytd == null ? null : Math.round(r.fytd / 5) })) }, { revenueTo: '2026-12-28' })
    expect(withMtd.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(withMtd.readUInt32BE(16)).toBeGreaterThan(plain.readUInt32BE(16))
  })
})
