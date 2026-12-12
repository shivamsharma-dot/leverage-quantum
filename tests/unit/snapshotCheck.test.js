// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { checkSnapshot } from '../../shared/snapshotCheck.mjs'

const A = '2026-12-12T05:00:00.123+00:00'
const B = '2026-12-01T03:00:00+00:00'
const manifest = { v: 2, parts: { '2026-11': { bytes: 10, version: B }, '2026-12': { bytes: 20, version: A } } }
const versions = { '2026-11': B, '2026-12': A }

describe('checkSnapshot (one stamp per part)', () => {
  it('is fresh when every wanted part was built at that part\'s current stamp', () => {
    expect(checkSnapshot({ versions, manifest, wanted: ['2026-11', '2026-12'] }))
      .toEqual({ fresh: true, parts: { '2026-11': { bytes: 10, version: B }, '2026-12': { bytes: 20, version: A } } })
  })
  it('treats the same instant written differently as equal', () => {
    expect(checkSnapshot({ versions: { '2026-12': '2026-12-12T05:00:00.123Z' }, manifest, wanted: ['2026-12'] }).fresh).toBe(true)
  })
  it('is stale for a month changed after its file was built (a hand delete in an old month)', () => {
    expect(checkSnapshot({ versions: { ...versions, '2026-11': A }, manifest, wanted: ['2026-11'] }))
      .toEqual({ fresh: false, reason: 'stale' })
  })
  it('stays fresh for an untouched month even when another month changed', () => {
    expect(checkSnapshot({ versions: { ...versions, '2026-12': '2026-12-13T00:00:00Z' }, manifest, wanted: ['2026-11'] }).fresh).toBe(true)
  })
  it('refuses a part with no stamp in the database', () => {
    expect(checkSnapshot({ versions: { '2026-12': A }, manifest, wanted: ['2026-11'] })).toEqual({ fresh: false, reason: 'no version' })
  })
  it('refuses a missing part, an old manifest, or no manifest', () => {
    expect(checkSnapshot({ versions: { ...versions, '2026-10': A }, manifest, wanted: ['2026-10'] })).toEqual({ fresh: false, reason: 'missing part' })
    expect(checkSnapshot({ versions, manifest: { v: 1, months: {} }, wanted: ['2026-11'] }).fresh).toBe(false)
    expect(checkSnapshot({ versions, manifest: null, wanted: ['2026-11'] }).fresh).toBe(false)
  })
  it('refuses when the caller expected a different stamp for the part', () => {
    expect(checkSnapshot({ versions, manifest, wanted: ['2026-12'], expected: { '2026-12': B } }))
      .toEqual({ fresh: false, reason: 'version changed' })
    expect(checkSnapshot({ versions, manifest, wanted: ['2026-12'], expected: { '2026-12': A } }).fresh).toBe(true)
  })
  it('refuses an empty request and unparseable stamps', () => {
    expect(checkSnapshot({ versions, manifest, wanted: [] }).fresh).toBe(false)
    const bad = { v: 2, parts: { x: { bytes: 1, version: 'garbage' } } }
    expect(checkSnapshot({ versions: { x: 'garbage' }, manifest: bad, wanted: ['x'] }).fresh).toBe(false)
  })
})
