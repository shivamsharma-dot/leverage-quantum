import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LoadNotice from '../../src/components/LoadNotice.jsx'

const at = new Date('2026-12-12T04:01:59Z')

describe('LoadNotice', () => {
  it('renders nothing when idle', () => {
    const { container } = render(<LoadNotice state={null} />)
    expect(container).toBeEmptyDOMElement()
  })
  it('shows a loading label and a progress bar with the percentage', () => {
    render(<LoadNotice state="loading" label="Loading applications" progress={0.426} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading applications… 43%')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '43')
  })
  it('clamps odd progress values and works without one', () => {
    const { rerender } = render(<LoadNotice state="loading" label="Loading" progress={7} />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
    rerender(<LoadNotice state="loading" label="Loading" progress={-1} />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
    rerender(<LoadNotice state="loading" label="Loading" />)
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
  })
  it('says it is refreshing and which copy is on screen', () => {
    render(<LoadNotice state="refreshing" copyTime={at} />)
    expect(screen.getByRole('status')).toHaveTextContent(/refreshing/i)
    expect(screen.getByRole('status')).toHaveTextContent(/copy from/i)
  })
  it('offers a retry when a refresh failed, and calls it on click and on keyboard', async () => {
    const onRetry = vi.fn()
    render(<LoadNotice state="refresh-failed" copyTime={at} onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn.t refresh/i)
    const btn = screen.getByRole('button', { name: /retry/i })
    await userEvent.click(btn)
    btn.focus()
    await userEvent.keyboard('{Enter}')
    expect(onRetry).toHaveBeenCalledTimes(2)
  })
  it('copes with a very long label', () => {
    render(<LoadNotice state="loading" label={'L'.repeat(400)} progress={0.5} />)
    expect(screen.getByRole('status').textContent.length).toBeGreaterThan(400)
  })
})

describe('LoadNotice copy-failed', () => {
  it('says this device could not keep a copy, without alarming', async () => {
    const { render, screen } = await import('@testing-library/react')
    const LoadNotice = (await import('../../src/components/LoadNotice.jsx')).default
    render(<LoadNotice state="copy-failed" />)
    const el = screen.getByRole('status')
    expect(el).toHaveTextContent(/couldn.t keep a copy/i)
    expect(el).toHaveTextContent(/next visit/i)
  })
})
