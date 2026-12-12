import { describe, it, expect } from 'vitest'
import { routeCodeKey } from '../../src/lib/routePrefetch.js'

describe('routeCodeKey', () => {
  it('maps a route (query string ignored) to its page code', () => {
    expect(routeCodeKey('/dashboard/overall-bigquery')).toBe('OverallDashboard')
    expect(routeCodeKey('/dashboard/apps?x=1')).toBe('AppsDashboard')
  })
  it('returns null for unknown routes and the login page', () => {
    expect(routeCodeKey('/login')).toBeNull()
    expect(routeCodeKey('/nope')).toBeNull()
    expect(routeCodeKey('')).toBeNull()
  })
})
