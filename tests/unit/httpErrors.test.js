import { describe, it, expect } from 'vitest'
import { friendlyReadError } from '../../src/lib/httpErrors.js'

describe('friendlyReadError', () => {
  it('turns a rate limit into plain English', () => {
    const m = friendlyReadError('apps_feed', 429, '{"error":"Too many requests."}')
    expect(m).toMatch(/too many requests/i)
    expect(m).not.toMatch(/apps_feed|429|\{/)
  })
  it('turns a busy or timed-out database into plain English', () => {
    for (const s of [500, 502, 503, 504]) {
      const m = friendlyReadError('apps_feed', s, '{"code":"57014"}')
      expect(m).toMatch(/busy|try again/i)
      expect(m).not.toMatch(/57014|\{/)
    }
  })
  it('keeps the technical body for other errors, so setup problems stay diagnosable', () => {
    const m = friendlyReadError('apps_feed', 400, 'column apps_feed.vertical does not exist')
    expect(m).toContain('column apps_feed.vertical does not exist')
  })
  it('handles a signed-out session', () => {
    expect(friendlyReadError('apps_feed', 401, '')).toMatch(/sign in/i)
  })
})
