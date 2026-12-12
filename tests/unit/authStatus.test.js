import { describe, it, expect, vi } from 'vitest'
import { classifyMe, checkMeWithRetry } from '../../src/lib/authStatus.js'

const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

describe('classifyMe', () => {
  it('maps statuses', () => {
    expect(classifyMe(200)).toBe('ok')
    expect(classifyMe(401)).toBe('signedOut')
    expect(classifyMe(429)).toBe('unavailable')
    expect(classifyMe(500)).toBe('unavailable')
    expect(classifyMe(503)).toBe('unavailable')
  })
})

describe('checkMeWithRetry', () => {
  const noWait = { delays: [0, 0, 0] }
  it('returns the user on the first good answer', async () => {
    const f = vi.fn().mockResolvedValue(res(200, { user: { email: 'a@x' } }))
    expect(await checkMeWithRetry(f, noWait)).toEqual({ state: 'ok', user: { email: 'a@x' } })
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('stops at once on a real 401', async () => {
    const f = vi.fn().mockResolvedValue(res(401, { user: null }))
    expect(await checkMeWithRetry(f, noWait)).toEqual({ state: 'signedOut', user: null })
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('retries a busy server and succeeds', async () => {
    const f = vi.fn().mockResolvedValueOnce(res(500)).mockResolvedValueOnce(res(429)).mockResolvedValue(res(200, { user: { email: 'a@x' } }))
    expect((await checkMeWithRetry(f, noWait)).state).toBe('ok')
    expect(f).toHaveBeenCalledTimes(3)
  })
  it('reports unavailable (not signed out) when every try fails', async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(res(503))
    expect(await checkMeWithRetry(f, noWait)).toEqual({ state: 'unavailable', user: null })
    expect(f).toHaveBeenCalledTimes(3)
  })
  it('treats a 200 with no user as signed out', async () => {
    const f = vi.fn().mockResolvedValue(res(200, { user: null }))
    expect(await checkMeWithRetry(f, noWait)).toEqual({ state: 'signedOut', user: null })
  })
})
