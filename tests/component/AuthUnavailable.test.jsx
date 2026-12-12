import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AuthUnavailable from '../../src/components/AuthUnavailable.jsx'

describe('AuthUnavailable', () => {
  it('explains the problem without implying the user is signed out', () => {
    render(<AuthUnavailable onRetry={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent(/can.t reach quantum/i)
    expect(screen.getByRole('alert')).not.toHaveTextContent(/sign in again/i)
  })
  it('retries on click and disables the button while retrying', async () => {
    let finish
    const onRetry = vi.fn(() => new Promise(r => { finish = r }))
    render(<AuthUnavailable onRetry={onRetry} />)
    const btn = screen.getByRole('button', { name: /try again/i })
    await userEvent.click(btn)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(btn).toBeDisabled()
    await userEvent.click(btn)
    expect(onRetry).toHaveBeenCalledTimes(1)
    finish()
    await vi.waitFor(() => expect(btn).not.toBeDisabled())
  })
})
