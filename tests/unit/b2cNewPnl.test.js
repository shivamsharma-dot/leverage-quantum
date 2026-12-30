import { describe, it, expect } from 'vitest'
import { parseNewPnlCsv, parseSheetDate, buildNewPnlMessage, NEW_PNL_BOLD } from '../../shared/b2cNewPnl.mjs'

// The 'New P&L' tab, A1:G28, as gviz CSV returns it (formatted values, headers=0).
// Made-up numbers (this repo is public): only the shape matches the real tab.
const CSV = [
  '"Line item","FYTD (₹)","% of rev","JFM est. (₹)","% of rev","FY 2026-27 (est.) (₹)","% of rev"',
  '"Revenue","","","","","",""',
  '"SR","2,00,00,000","20.00%","80,00,000","20.00%","2,80,00,000","20.00%"',
  '"AC","3,00,00,000","30.00%","1,20,00,000","30.00%","4,20,00,000","30.00%"',
  '"Leverage One","4,50,00,000","45.00%","1,80,00,000","45.00%","6,30,00,000","45.00%"',
  '"Upskilling","30,00,000","3.00%","12,00,000","3.00%","42,00,000","3.00%"',
  '"Ancillary","20,00,000","2.00%","8,00,000","2.00%","28,00,000","2.00%"',
  '"Total revenue","10,00,00,000","100.00%","4,00,00,000","100.00%","14,00,00,000","100.00%"',
  '"1. Product cost","4,50,00,000","45.00%","1,60,00,000","40.00%","6,10,00,000","43.57%"',
  '"Organic and branding","10,00,000","1.00%","0","0.00%","10,00,000","0.71%"',
  '"Contribution profit","-2,500,000","-2.50%","50,00,000","12.50%","2,500,000","1.79%"',
  '"EBITDA","-15,000,000","-15.00%","20,00,000","5.00%","-13,000,000","-9.29%"',
].join('\n')

describe('parseNewPnlCsv', () => {
  it('reads every line with its three amounts and skips the header row', () => {
    const p = parseNewPnlCsv(CSV)
    expect(p.rows[0]).toEqual({ label: 'Revenue', mtd: null, fytd: null, jfm: null, fy: null })
    const sr = p.rows.find(r => r.label === 'SR')
    expect(sr).toEqual({ label: 'SR', mtd: null, fytd: 20000000, jfm: 8000000, fy: 28000000 })
    expect(p.rows.some(r => r.label === 'Line item')).toBe(false)
  })

  it('keeps negatives in both grouping styles and a real zero as 0', () => {
    const p = parseNewPnlCsv(CSV)
    expect(p.rows.find(r => r.label === 'EBITDA').fytd).toBe(-15000000)
    expect(p.rows.find(r => r.label === 'Contribution profit').fytd).toBe(-2500000)
    expect(p.rows.find(r => r.label === 'Organic and branding').jfm).toBe(0)
  })

  it('returns configured:false for an empty or header-only tab', () => {
    expect(parseNewPnlCsv('').configured).toBe(false)
    expect(parseNewPnlCsv('"Line item","FYTD (₹)"').configured).toBe(false)
  })
})

describe('parseSheetDate', () => {
  it('turns the sheet date (M/D/YYYY) into ISO', () => {
    expect(parseSheetDate('12/28/2026')).toBe('2026-12-28')
    expect(parseSheetDate('1/5/2027')).toBe('2027-01-05')
  })
  it('passes ISO through and rejects junk', () => {
    expect(parseSheetDate('2026-12-28')).toBe('2026-12-28')
    expect(parseSheetDate('')).toBe(null)
    expect(parseSheetDate('soon')).toBe(null)
  })
})

describe('buildNewPnlMessage', () => {
  const parsed = parseNewPnlCsv(CSV)
  const m = buildNewPnlMessage(parsed, { revenueTo: '2026-12-28' })

  it('has the seven columns in order', () => {
    expect(m.table.columns).toEqual(['Line item', 'FYTD', '% of rev', 'JFM est.', '% of rev', 'FY 2026-27 (est.)', '% of rev'])
  })

  it('writes ₹ short form and works out % of revenue itself', () => {
    const sr = m.table.rows.find(r => r[0] === 'SR')
    expect(sr).toEqual(['SR', '₹2.00 Cr', '20.0%', '₹80.00 L', '20.0%', '₹2.80 Cr', '20.0%'])
    const ebitda = m.table.rows.find(r => r[0] === 'EBITDA')
    expect(ebitda[1]).toBe('-₹1.50 Cr')
    expect(ebitda[2]).toBe('-15.0%')
  })

  it('leaves out the bare Revenue heading row and bolds the totals', () => {
    expect(m.table.rows.some(r => r[0] === 'Revenue')).toBe(false)
    const bold = m.table.strongRows.map(i => m.table.rows[i][0])
    expect(bold).toEqual(['Total revenue', '1. Product cost', 'Contribution profit', 'EBITDA'])
    expect(NEW_PNL_BOLD.has('Total cost')).toBe(true)
  })

  it('says the FYTD period and carries "Through" for the approval summary', () => {
    expect(m.text).toContain('Through 2026-12-28')
    expect(m.blocks[1].elements[0].text).toContain('1 Apr to 28 Dec 2026')
    expect(m.blocks.some(b => b.type === 'table')).toBe(true)
  })

  it('shows a dash for % when revenue is zero, never Infinity', () => {
    const z = buildNewPnlMessage({ configured: true, rows: [
      { label: 'Total revenue', fytd: 100, jfm: 0, fy: 100 },
      { label: 'EBITDA', fytd: -5, jfm: -3, fy: -8 },
    ] }, { revenueTo: '2026-12-28' })
    const e = z.table.rows.find(r => r[0] === 'EBITDA')
    expect(e[4]).toBe('-')
    expect(e[2]).toBe('-5.0%')
  })
})

// 30 Dec 2026: MTD column (Manish Singh's ask). Made-up numbers.
describe('MTD layout (9 columns)', () => {
  const CSV9 = [
    '"Line item","","","","","","","",""',
    '"Revenue","","","","","","","",""',
    '"SR","50,00,000","25.00%","2,00,00,000","20.00%","80,00,000","20.00%","2,80,00,000","20.00%"',
    '"Total revenue","2,00,00,000","100.00%","10,00,00,000","100.00%","4,00,00,000","100.00%","14,00,00,000","100.00%"',
    '"EBITDA","-30,00,000","-15.00%","-1,50,00,000","-15.00%","20,00,000","5.00%","-1,30,00,000","-9.29%"',
  ].join('\n')
  it('reads MTD, FYTD, JFM and FY from a 9-column tab', () => {
    const p = parseNewPnlCsv(CSV9)
    expect(p.hasMtd).toBe(true)
    expect(p.rows.find(r => r.label === 'SR')).toEqual({ label: 'SR', mtd: 5000000, fytd: 20000000, jfm: 8000000, fy: 28000000 })
  })
  it('keeps reading the old 7-column tab, with no MTD', () => {
    const p = parseNewPnlCsv('"SR","2,00,00,000","20.00%","80,00,000","20.00%","2,80,00,000","20.00%"\n"Total revenue","10,00,00,000","100%","4,00,00,000","100%","14,00,00,000","100%"')
    expect(p.hasMtd).toBe(false)
    expect(p.rows[0].fytd).toBe(20000000)
    expect(p.rows[0].mtd).toBe(null)
  })
  it('puts MTD first in the message, with its own % of revenue', () => {
    const m = buildNewPnlMessage(parseNewPnlCsv(CSV9), { revenueTo: '2026-12-28' })
    expect(m.table.columns).toEqual(['Line item', 'MTD', '% of rev', 'FYTD', '% of rev', 'JFM est.', '% of rev', 'FY 2026-27 (est.)', '% of rev'])
    expect(m.table.rows.find(r => r[0] === 'EBITDA')).toEqual(['EBITDA', '-₹30.00 L', '-15.0%', '-₹1.50 Cr', '-15.0%', '₹20.00 L', '5.0%', '-₹1.30 Cr', '-9.3%'])
    expect(m.text).toMatch(/MTD: 1 to 28 Dec 2026/)
  })
})
