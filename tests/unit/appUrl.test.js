import { describe, it, expect } from 'vitest'
import { APP_URL } from '../../shared/appUrl.mjs'
import { QUANTUM_URL, buildWelcomeEmail } from '../../lib/welcomeEmail.mjs'

// quantum.leverageedu.com is moving to the migrated project (14 Dec 2026). This app
// (B2C only) lives on its own Vercel address, and every link it sends must point there.
describe('app address after the domain move', () => {
  it('is the B2C app Vercel address', () => {
    expect(APP_URL).toBe('https://leverage-quantum-leverage-quantum.vercel.app')
  })
  it('the welcome email links to it, not the old domain', () => {
    expect(QUANTUM_URL).toBe(APP_URL)
    const out = buildWelcomeEmail({ email: 'someone@leverageedu.com', role: 'viewer:ceo_b2c_pnl', addedBy: 'owner@leverageedu.com' })
    const html = typeof out === 'string' ? out : out.html
    expect(html).toContain(APP_URL)
    expect(html).not.toContain('quantum.leverageedu.com')
  })
})

describe('nothing still calls the old domain', () => {
  it('no workflow, server or page file uses quantum.leverageedu.com', async () => {
    const { execSync } = await import('node:child_process')
    const out = execSync("grep -rln 'quantum\\.leverageedu\\.com' .github/workflows api lib src || true", { encoding: 'utf8' }).trim()
    expect(out).toBe('')
  })
})
