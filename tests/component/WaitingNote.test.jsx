import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import WaitingNote from '../../src/components/WaitingNote.jsx'

afterEach(() => vi.useRealTimers())

describe('WaitingNote', () => {
  it('shows the label and elapsed seconds, and the hint only once it is slow', async () => {
    vi.useFakeTimers()
    render(<WaitingNote label="Loading the Daily QLs sheet" hint="Google’s sheet can take up to a minute." slowAfter={8} />)
    const el = screen.getByRole('status')
    expect(el).toHaveTextContent(/loading the daily qls sheet/i)
    expect(el).not.toHaveTextContent(/up to a minute/i)
    await act(async () => { vi.advanceTimersByTime(9000) })
    expect(el).toHaveTextContent(/9 s/)
    expect(el).toHaveTextContent(/up to a minute/i)
  })
})
