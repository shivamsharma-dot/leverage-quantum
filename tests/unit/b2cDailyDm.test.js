import { describe, it, expect } from 'vitest'
import { parseDmUsers, dmLabel, approvalRoute, b2cImageTitle, sentDmIdsFromLogs, remainingDmUsers } from '../../lib/b2cDailyDm.mjs'

describe('parseDmUsers', () => {
  it('takes {id, name} objects and bare ids, drops junk and duplicates', () => {
    const out = parseDmUsers([
      { id: 'U0AAAAAAAA1', name: 'Person One' },
      'U0BBBBBBBB2',
      { id: 'U0AAAAAAAA1', name: 'Dup' },
      'not-an-id', { name: 'no id' }, null, 42, 'C0CHANNEL01',
    ])
    expect(out).toEqual([
      { id: 'U0AAAAAAAA1', name: 'Person One' },
      { id: 'U0BBBBBBBB2', name: '' },
    ])
  })
  it('is empty for anything that is not a list', () => {
    expect(parseDmUsers(null)).toEqual([])
    expect(parseDmUsers('U0AAAAAAAA1')).toEqual([])
    expect(parseDmUsers({})).toEqual([])
  })
  it('caps the list at 10 people', () => {
    const many = Array.from({ length: 15 }, (_, i) => 'U0AAAAAA' + String(i).padStart(3, '0'))
    expect(parseDmUsers(many)).toHaveLength(10)
  })
})

describe('dmLabel', () => {
  it('names people, falling back to the id', () => {
    expect(dmLabel([{ id: 'U0AAAAAAAA1', name: 'Person One' }, { id: 'U0BBBBBBBB2', name: '' }])).toBe('DM: Person One, U0BBBBBBBB2')
  })
})

describe('approvalRoute', () => {
  const users = [{ id: 'U0AAAAAAAA1', name: 'Person One' }]
  it('sends the Daily Report statements to the DMs once DM users are set', () => {
    expect(approvalRoute('pnl', users)).toBe('dm')
    expect(approvalRoute('cashflow', users)).toBe('dm')
  })
  it('keeps the new-format report on the channel', () => {
    expect(approvalRoute('pnl_new', users)).toBe('channel')
    expect(approvalRoute('cashflow_new', users)).toBe('channel')
  })
  it('uses the channel for everything when no DM users are set', () => {
    expect(approvalRoute('pnl', [])).toBe('channel')
    expect(approvalRoute('cashflow', [])).toBe('channel')
  })
})

describe('b2cImageTitle', () => {
  it('titles the picture by report', () => {
    expect(b2cImageTitle('pnl_new')).toBe('B2C P&L (new format)')
    expect(b2cImageTitle('cashflow')).toBe('Cash Flow statement')
    expect(b2cImageTitle('cashflow_new')).toBe('Cash Flow statement')
  })
})

describe('approvalRoute for the MTD statement', () => {
  it('pnl_new_mtd never goes to the old Daily Report DMs', () => {
    expect(approvalRoute('pnl_new_mtd', [{ id: 'U1', name: 'A' }])).toBe('channel')
  })
})

describe('MTD DMs: once a day per person', () => {
  const users = [{ id: 'U1', name: 'A' }, { id: 'U2', name: 'B' }, { id: 'U3', name: 'C' }]
  it('reads who already got it from the day\'s log rows', () => {
    const rows = [{ recipients: ['slack-dm:U1'] }, { recipients: ['slack-dm:U2', 'slack:#x'] }, { recipients: null }]
    expect([...sentDmIdsFromLogs(rows)].sort()).toEqual(['U1', 'U2'])
  })
  it('keeps only the people not sent yet', () => {
    expect(remainingDmUsers(users, new Set(['U1', 'U3']))).toEqual([{ id: 'U2', name: 'B' }])
  })
  it('nobody sent yet: everyone; everybody sent: nobody', () => {
    expect(remainingDmUsers(users, new Set())).toEqual(users)
    expect(remainingDmUsers(users, new Set(['U1', 'U2', 'U3']))).toEqual([])
  })
  it('no log rows at all is safe', () => {
    expect(sentDmIdsFromLogs(undefined).size).toBe(0)
  })
})
