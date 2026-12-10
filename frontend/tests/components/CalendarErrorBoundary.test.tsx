// @vitest-environment happy-dom
//
// 某个日历视图崩掉时：正文只说怎么办，原始报错只能从「复制详情」拿到。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (k: string) => k })
}))

import { CalendarErrorBoundary } from '../../src/shared/components/calendar/CalendarErrorBoundary'

let broken = true
function View(): React.ReactElement {
  if (broken) throw new Error("Cannot read properties of undefined (reading 'id')")
  return <p>视图内容</p>
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  broken = true
})

describe('CalendarErrorBoundary', () => {
  test('不显示原始报错；「复制详情」里有；点「重试」重新加载', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const { container } = render(
      <CalendarErrorBoundary viewName="周视图">
        <View />
      </CalendarErrorBoundary>
    )
    expect(container.textContent).not.toMatch(/Cannot read|DevTools|console/)
    fireEvent.click(screen.getByRole('button', { name: 'common.copyDetails' }))
    return Promise.resolve().then(() => {
      expect(writeText.mock.calls[0][0]).toContain('Cannot read properties')
      broken = false
      fireEvent.click(screen.getAllByRole('button')[0])
      expect(screen.getByText('视图内容')).toBeTruthy()
      vi.unstubAllGlobals()
    })
  })
})
