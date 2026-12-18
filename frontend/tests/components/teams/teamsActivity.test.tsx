// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const reportActivity = vi.hoisted(() => vi.fn())
vi.mock('@shared/api/teams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/teams')>()),
  getTeamsApi: () => ({ reportActivity })
}))

import { useReportTeamsActivity } from '@shared/components/teams/hooks'
import { useTabWorkspace } from '@shared/state/tab-workspace'

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

const reported = (): string[] => reportActivity.mock.calls.map(([state]) => state as string)

describe('useReportTeamsActivity', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    reportActivity.mockReset().mockResolvedValue({})
    setHidden(false)
    useTabWorkspace.getState().setMainPage('today')
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  test('reports every change at once and repeats only while the window is visible', () => {
    renderHook(() => useReportTeamsActivity(true))
    expect(reported()).toEqual(['foreground_other'])

    act(() => useTabWorkspace.getState().setMainPage('teams'))
    expect(reported()).toEqual(['foreground_other', 'foreground_teams'])
    act(() => void vi.advanceTimersByTime(60_000))
    expect(reported().at(-1)).toBe('foreground_teams')
    expect(reported()).toHaveLength(3)

    act(() => setHidden(true))
    expect(reported().at(-1)).toBe('background')
    act(() => void vi.advanceTimersByTime(300_000))
    expect(reported()).toHaveLength(4)
  })

  test('stays silent while Teams is disabled', () => {
    renderHook(() => useReportTeamsActivity(false))
    act(() => useTabWorkspace.getState().setMainPage('teams'))
    act(() => void vi.advanceTimersByTime(120_000))
    expect(reportActivity).not.toHaveBeenCalled()
  })
})
