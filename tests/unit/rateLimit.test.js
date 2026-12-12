// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'

const supabaseAdmin = vi.fn()
vi.mock('../../lib/auth.mjs', () => ({ supabaseAdmin: (...a) => supabaseAdmin(...a) }))
const { limited, rateLimit, clientIp } = await import('../../lib/rateLimit.mjs')

function mockRes() {
  const r = { headers: {}, statusCode: 200, body: null }
  r.setHeader = (k, v) => { r.headers[k] = v }
  r.status = c => { r.statusCode = c; return r }
  r.json = b => { r.body = b; return r }
  return r
}



describe('rateLimit', () => {
  it('allows when the counter says true', async () => {
    supabaseAdmin.mockResolvedValue({ ok: true, json: async () => true })
    expect(await rateLimit('k', 60, 5)).toBe(true)
  })
  it('blocks when the counter says false', async () => {
    supabaseAdmin.mockResolvedValue({ ok: true, json: async () => false })
    expect(await rateLimit('k', 60, 5)).toBe(false)
  })
  it('fails open when the database errors or is unreachable', async () => {
    supabaseAdmin.mockResolvedValue({ ok: false, status: 500 })
    expect(await rateLimit('k', 60, 5)).toBe(true)
    supabaseAdmin.mockImplementation(async () => { throw new Error('down') })
    expect(await rateLimit('k', 60, 5)).toBe(true)
  })
})

describe('limited', () => {
  it('sends a 429 with Retry-After and a plain-English message', async () => {
    supabaseAdmin.mockResolvedValue({ ok: true, json: async () => false })
    const res = mockRes()
    expect(await limited(res, 'k', 600, 5)).toBe(true)
    expect(res.statusCode).toBe(429)
    expect(res.headers['Retry-After']).toBe('600')
    expect(res.body.error).toMatch(/too many requests/i)
    expect(res.body.error).toMatch(/minute/i)
  })
  it('does nothing when allowed', async () => {
    supabaseAdmin.mockResolvedValue({ ok: true, json: async () => true })
    const res = mockRes()
    expect(await limited(res, 'k', 600, 5)).toBe(false)
    expect(res.statusCode).toBe(200)
  })
})

describe('clientIp', () => {
  it('uses the first forwarded address', () => {
    expect(clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } })).toBe('1.2.3.4')
    expect(clientIp({ headers: {} })).toBe('unknown')
  })
})
