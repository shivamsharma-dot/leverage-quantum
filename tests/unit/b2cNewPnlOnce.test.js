// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { pickOnceJob, onceProblems } from '../../lib/b2cNewPnlReport.mjs'

// 2 Jan 2027: one-time month-close post to the core channel (P&L with MTD now, Cash Flow later).
const built = {
  revenueTo: '2026-12-31',
  mtdJob: { statement: 'pnl_new_mtd', messages: [{ text: 'mtd' }] },
  jobs: [{ statement: 'pnl_new', messages: [{ text: 'fytd' }] }, { statement: 'cashflow_new', messages: [{ text: 'cf' }] }],
}

describe('pickOnceJob', () => {
  it('P&L with MTD picks the MTD job', () => { expect(pickOnceJob(built, 'pnl', true).statement).toBe('pnl_new_mtd') })
  it('P&L without MTD picks the channel job', () => { expect(pickOnceJob(built, 'pnl', false).statement).toBe('pnl_new') })
  it('cashflow picks the Cash Flow job', () => { expect(pickOnceJob(built, 'cashflow').statement).toBe('cashflow_new') })
  it('MTD asked but the tab has none: null', () => { expect(pickOnceJob({ ...built, mtdJob: null }, 'pnl', true)).toBeNull() })
  it('unknown part: null', () => { expect(pickOnceJob(built, 'x')).toBeNull() })
})

describe('onceProblems', () => {
  const checks = { cutoff: '2026-12-31', problems: [] }
  it('P&L: clean when the tab runs to the checked day', () => { expect(onceProblems(checks, '2026-12-31', 'pnl')).toEqual([]) })
  it('P&L: the tab must run to the checked day', () => { expect(onceProblems(checks, '2027-01-01', 'pnl')[0]).toMatch(/runs to/) })
  it('Cash Flow: the New P&L date does not matter', () => { expect(onceProblems(checks, '2027-01-01', 'cashflow')).toEqual([]) })
  it('keeps the sheet check problems', () => { expect(onceProblems({ cutoff: '2026-12-31', problems: ['x'] }, '2026-12-31', 'cashflow')).toEqual(['x']) })
})
