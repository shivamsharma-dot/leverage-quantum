import { describe, it, expect, vi, beforeEach } from 'vitest'

// /api/auth?action=me must end the session of someone who has been removed from
// allowed_users, instead of keeping them signed in until the 8-hour cookie expires.
const state = { user: null, dbRows: [], dbFails: false }
vi.mock('google-auth-library', () => ({ OAuth2Client: class {} }))
vi.mock('../../lib/rateLimit.mjs', () => ({ limited: async () => false, clientIp: () => '1.1.1.1' }))
vi.mock('../../lib/auth.mjs', () => ({
  ALLOWED_DOMAIN: 'leverageedu.com',
  SUPERADMINS: ['owner@leverageedu.com'],
  signSession: u => 'signed:' + u.role,
  sessionCookie: t => 'quantum_session=' + t,
  clearCookie: () => 'quantum_session=; Max-Age=0',
  getSessionUser: () => state.user,
  supabaseAdmin: async () => {
    if (state.dbFails) throw new Error('db down')
    return { json: async () => state.dbRows }
  },
}))

const { default: handler } = await import('../../api/auth.mjs')

function call() {
  const res = {
    statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v },
    status(c) { this.statusCode = c; return this },
    json(b) { this.body = b; return this },
  }
  return handler({ query: { action: 'me' }, headers: {}, method: 'GET' }, res).then(() => res)
}

describe('/api/auth?action=me after a user is removed', () => {
  beforeEach(() => { state.user = null; state.dbRows = []; state.dbFails = false })

  it('a removed user gets 401 and the session cookie is cleared', async () => {
    state.user = { email: 'gone@leverageedu.com', name: 'Gone', role: 'viewer' }
    state.dbRows = []
    const res = await call()
    expect(res.statusCode).toBe(401)
    expect(res.body).toEqual({ user: null })
    expect(res.headers['Set-Cookie']).toContain('Max-Age=0')
  })

  it('a user still on the list stays signed in', async () => {
    state.user = { email: 'kept@leverageedu.com', name: 'Kept', role: 'viewer:ceo_b2c_pnl' }
    state.dbRows = [{ role: 'viewer:ceo_b2c_pnl' }]
    const res = await call()
    expect(res.statusCode).toBe(200)
    expect(res.body.user.email).toBe('kept@leverageedu.com')
  })

  it('the owner stays admin even without a row', async () => {
    state.user = { email: 'owner@leverageedu.com', name: 'Owner', role: 'admin' }
    state.dbRows = []
    const res = await call()
    expect(res.statusCode).toBe(200)
    expect(res.body.user.role).toBe('admin')
  })

  it('a database outage does not sign anyone out', async () => {
    state.user = { email: 'kept@leverageedu.com', name: 'Kept', role: 'viewer' }
    state.dbFails = true
    const res = await call()
    expect(res.statusCode).toBe(200)
    expect(res.body.user.role).toBe('viewer')
  })
})
