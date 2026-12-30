// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { buildNewPnlJob, revenueToFromDatesCsv, newPnlDirectProblems, NEW_PNL_STATEMENT, NEW_PNL_IMAGE_TITLE } from '../../lib/b2cNewPnlReport.mjs'

// Made-up numbers (this repo is public), in the shape gviz returns for the tab (headers=0):
// numeric columns' header text comes back blank.
const TABLE = [
  '"Line item","","","","","",""',
  '"Revenue","","","","","",""',
  '"SR","2,00,00,000","20.00%","80,00,000","20.00%","2,80,00,000","20.00%"',
  '"Total revenue","10,00,00,000","100.00%","4,00,00,000","100.00%","14,00,00,000","100.00%"',
  '"Total cost","9,00,00,000","90.00%","3,00,00,000","75.00%","12,00,00,000","85.71%"',
  '"EBITDA","-15,000,000","-15.00%","20,00,000","5.00%","-13,000,000","-9.29%"',
  '',
].join('\n')
const DATES = '"Revenue to","12/28/2026"\n"Fixed cost to","12/31/2026"\n'

describe('buildNewPnlJob', () => {
  it('builds the pnl_new job: one table message and the picture with its own title', () => {
    const { revenueTo, job } = buildNewPnlJob({ tableCsv: TABLE, datesCsv: DATES })
    expect(revenueTo).toBe('2026-12-28')
    expect(job.statement).toBe(NEW_PNL_STATEMENT)
    expect(job.messages).toHaveLength(1)
    const m = job.messages[0]
    expect(m.text).toContain('Through 2026-12-28')
    expect(m.table.rows.find(r => r[0] === 'EBITDA')).toEqual(['EBITDA', '-₹1.50 Cr', '-15.0%', '₹20.00 L', '5.0%', '-₹1.30 Cr', '-9.3%'])
    expect(job.image.title).toBe(NEW_PNL_IMAGE_TITLE)
    expect(job.image.filename).toBe('b2c-pnl-new-format-2026-12-28')
    expect(Buffer.from(job.image.pngBase64, 'base64').subarray(0, 4).toString('hex')).toBe('89504e47')
  })

  it('refuses an empty tab rather than posting a blank report', () => {
    expect(() => buildNewPnlJob({ tableCsv: '"Line item","","","","","",""', datesCsv: DATES })).toThrow(/empty or missing/)
  })

  it('does not report a picture error on a good build', () => {
    const onImageError = vi.fn()
    const { job } = buildNewPnlJob({ tableCsv: TABLE, datesCsv: DATES }, { onImageError })
    expect(job.image).not.toBeNull()
    expect(onImageError).not.toHaveBeenCalled()
  })
})

describe('revenueToFromDatesCsv', () => {
  it('reads the first row only and copes with a missing date', () => {
    expect(revenueToFromDatesCsv(DATES)).toBe('2026-12-28')
    expect(revenueToFromDatesCsv('"Revenue to",""')).toBe(null)
    expect(revenueToFromDatesCsv('')).toBe(null)
  })
})

describe('newPnlDirectProblems', () => {
  it('passes when the sheet checks pass and the New P&L runs to the same day', () => {
    expect(newPnlDirectProblems({ ok: true, cutoff: '2026-12-28', problems: [] }, '2026-12-28')).toEqual([])
  })
  it('keeps every sheet-check problem', () => {
    expect(newPnlDirectProblems({ ok: false, cutoff: '2026-12-28', problems: ['a', 'b'] }, '2026-12-28')).toEqual(['a', 'b'])
  })
  it('flags a New P&L that does not run to the checked day', () => {
    const p = newPnlDirectProblems({ ok: true, cutoff: '2026-12-28', problems: [] }, '2026-12-27')
    expect(p).toHaveLength(1)
    expect(p[0]).toMatch(/27 Dec/)
    expect(p[0]).toMatch(/28 Dec/)
  })
  it('flags a missing New P&L date', () => {
    expect(newPnlDirectProblems({ ok: true, cutoff: '2026-12-28', problems: [] }, null)[0]).toMatch(/New P&L/)
  })
  it('handles checks that could not run', () => {
    expect(newPnlDirectProblems(null, '2026-12-28')[0]).toMatch(/could not run/i)
  })
})

describe('revenueToFromDatesCsv after the MTD column moved the helper dates', () => {
  it('finds "Revenue to" wherever it sits in the first row', () => {
    expect(revenueToFromDatesCsv('"% of rev","","Revenue to","12/28/2026"\n"","","Fixed cost to","12/31/2026"')).toBe('2026-12-28')
    expect(revenueToFromDatesCsv('"Revenue to","12/28/2026","",""')).toBe('2026-12-28')
  })
})
