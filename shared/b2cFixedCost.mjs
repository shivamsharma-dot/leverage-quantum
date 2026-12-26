// B2C Daily P&L: fixed costs count for the whole month (from December 2026).
//
// Rule from 26 Dec 2026 (owner): People, Offline Cost, Corp. Overheads and
// Corp. Salary are fixed monthly costs that have been incurred, so MTD, H2 and
// YTD carry the whole month of them, not only the days up to yesterday.
// Revenue, Performance Marketing and Product Operating Cost still stop at the
// cut-off day. Finance's Daily P&L tab now has those four columns filled to the
// month's last day (monthly / days in month), and this helper turns the rows
// after the cut-off into fixed-cost-only rows for the period totals.
export const B2C_FIXED_FROM_MONTH = '2026-12'
export const B2C_FIXED_KEYS = ['people', 'offCost', 'corp', 'corpSalary']

function n(v) { return typeof v === 'number' && isFinite(v) ? v : 0 }

export function b2cFixedRestOfMonth(days, cutoff) {
  if (typeof cutoff !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) return []
  const month = cutoff.slice(0, 7)
  if (month < B2C_FIXED_FROM_MONTH) return []
  return (days || [])
    .filter(d => d && typeof d.date === 'string' && d.date > cutoff && d.date.slice(0, 7) === month)
    .map(d => {
      const people = n(d.people), offCost = n(d.offCost), corp = n(d.corp), corpSalary = n(d.corpSalary)
      const cost = people + offCost + corp + corpSalary
      return {
        date: d.date, month: d.month, fixedOnly: true,
        people, offCost, corp, corpSalary,
        totalCost: cost,
        // Contribution Profit (sheet col T) = revenue - People - PM - Product Op - Offline - Corp. Salary.
        ebitdaBeforeCorp: -(people + offCost + corpSalary),
        net: -cost,
      }
    })
    .filter(r => r.totalCost !== 0)
}
