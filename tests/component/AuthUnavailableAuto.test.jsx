import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import AuthUnavailable from '../../src/components/AuthUnavailable.jsx'

afterEach(() => vi.useRealTimers())

describe('AuthUnavailable retries by itself', () => {
  it('counts down and retries when it reaches zero', async () => {
    vi.useFakeTimers()
    const onRetry = vi.fn(async () => {})
    render(<AuthUnavailable onRetry={onRetry} autoRetrySeconds={15} />)
    expect(screen.getByText(/trying again in 15 s/i)).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(screen.getByText(/trying again in 10 s/i)).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(10000) })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
  it('retries straight away when the connection comes back', async () => {
    const onRetry = vi.fn(async () => {})
    render(<AuthUnavailable onRetry={onRetry} autoRetrySeconds={15} />)
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
  it('Try again is a real button reachable by keyboard', () => {
    render(<AuthUnavailable onRetry={() => {}} />)
    const btn = screen.getByRole('button', { name: /try again/i })
    btn.focus()
    expect(btn).toHaveFocus()
  })
})
