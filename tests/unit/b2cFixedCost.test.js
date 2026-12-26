import { describe, it, expect } from 'vitest'
import { b2cFixedRestOfMonth } from '../../shared/b2cFixedCost.mjs'
import { buildB2CServerContext } from '../../lib/b2cServerContext.mjs'

const fixed = { people: 892464, offCost: 101853, corp: 806452, corpSalary: 290323 }
const DAILY = 892464 + 101853 + 806452 + 290323

function dec(day, extra) {
  const date = '2026-12-' + String(day).padStart(2, '0')
  return Object.assign({ date, month: 'December-2026' }, fixed, extra || {})
}

describe('b2cFixedRestOfMonth', () => {
  it('returns the fixed-only rows after the cut-off in the same month', () => {
    const days = [dec(24, { pm: 5 }), dec(25), dec(26), dec(31), { date: '2027-01-01', people: 9 }]
    const r = b2cFixedRestOfMonth(days, '2026-12-25')
    expect(r.map(x => x.date)).toEqual(['2026-12-26', '2026-12-31'])
    expect(r[0].totalCost).toBe(DAILY)
    expect(r[0].net).toBe(-DAILY)
    expect(r[0].ebitdaBeforeCorp).toBe(-(892464 + 101853 + 290323))
    expect(r[0].pm).toBeUndefined()
    expect(r[0].op).toBeUndefined()
  })
  it('does nothing before December 2026', () => {
    expect(b2cFixedRestOfMonth([{ date: '2026-11-30', people: 1 }], '2026-11-20')).toEqual([])
  })
  it('handles empty, bad and blank input', () => {
    expect(b2cFixedRestOfMonth(null, '2026-12-25')).toEqual([])
    expect(b2cFixedRestOfMonth([dec(26)], 'bad')).toEqual([])
    expect(b2cFixedRestOfMonth([{ date: '2026-12-27' }], '2026-12-25')).toEqual([])
  })
  it('the last day of the month leaves nothing to add', () => {
    expect(b2cFixedRestOfMonth([dec(31)], '2026-12-31')).toEqual([])
  })
})

describe('buildB2CServerContext with fixed costs', () => {
  const days = [dec(1, { srOnline: 100, pm: 10, op: 20, totalRev: 100 }), dec(2), dec(3)]
  for (const d of days) { d.totalCost = DAILY + (d.pm || 0) + (d.op || 0); d.net = (d.totalRev || 0) - d.totalCost }

  it('MTD/H2/YTD carry the full month of fixed cost; Last Day does not', () => {
    const c = buildB2CServerContext(days, 'pnl', '2026-12-01')
    expect(c.raw.day.cost).toBe(DAILY + 30)
    expect(c.raw.mtd.cost).toBe(DAILY * 3 + 30)
    expect(c.raw.mtd.pm).toBe(10)
    expect(c.raw.mtd.rev).toBe(100)
    expect(c.raw.h2.cost).toBe(DAILY * 3 + 30)
    expect(c.raw.fy.cost).toBe(DAILY * 3 + 30)
    expect(c.raw.mtd.net).toBe(100 - (DAILY * 3 + 30))
  })
  it('cash flow is untouched', () => {
    const c = buildB2CServerContext(days, 'cashflow', '2026-12-01')
    expect(c.raw.mtd.cost).toBe(DAILY + 30)
  })
})
