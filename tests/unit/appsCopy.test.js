import { describe, it, expect } from 'vitest'
import { isCopyUsable, copyMatches, COPY_TTL_MS } from '../../src/lib/appsCopy.js'

const now = Date.parse('2026-12-12T10:00:00Z')

describe('isCopyUsable', () => {
  it('accepts a version-2 copy saved less than 24 hours ago', () => {
    expect(isCopyUsable({ v: 2, ts: now - 1000, parts: [new ArrayBuffer(1)] }, now)).toBe(true)
  })
  it('rejects a copy older than 24 hours', () => {
    expect(isCopyUsable({ v: 2, ts: now - COPY_TTL_MS - 1, parts: [new ArrayBuffer(1)] }, now)).toBe(false)
  })
  it('rejects old-format copies (the 2026-12-12 version-1 copy had no expiry)', () => {
    expect(isCopyUsable({ rows: [{}], syncedAt: '2026-12-12' }, now)).toBe(false)
  })
  it('rejects missing, timeless, future-dated or empty copies', () => {
    expect(isCopyUsable(null, now)).toBe(false)
    expect(isCopyUsable({ v: 2, parts: [new ArrayBuffer(1)] }, now)).toBe(false)
    expect(isCopyUsable({ v: 2, ts: now + 60 * 60 * 1000, parts: [new ArrayBuffer(1)] }, now)).toBe(false)
    expect(isCopyUsable({ v: 2, ts: now, parts: [] }, now)).toBe(false)
  })
})

describe('copyMatches', () => {
  it('matches on the snapshot version when both have one', () => {
    expect(copyMatches({ version: 'A', syncedAt: 'x' }, { version: 'A', syncedAt: 'y' })).toBe(true)
    expect(copyMatches({ version: 'A' }, { version: 'B' })).toBe(false)
  })
  it('falls back to the sync time when a version is missing', () => {
    expect(copyMatches({ syncedAt: '2026-12-12T04:01:59+00:00' }, { syncedAt: '2026-12-12T04:01:59Z' })).toBe(true)
    expect(copyMatches({ syncedAt: '2026-12-11T04:01:59Z' }, { syncedAt: '2026-12-12T04:01:59Z' })).toBe(false)
  })
  it('never matches when nothing can be compared', () => {
    expect(copyMatches({}, {})).toBe(false)
    expect(copyMatches(null, { version: 'A' })).toBe(false)
  })
})
