// @vitest-environment happy-dom
//
// 今天页头「下一个硬时间点」：当天的全天日程从本地零点起就算已经开始，不倒计时到 UTC 零点。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { TodayNextHardPoint } from '@shared/components/today/TodayNextHardPoint'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('全天日程', () => {
  test.each(['America/Los_Angeles', 'Asia/Shanghai', 'UTC'])('%s 当天早上 7 点', (zone) => {
    vi.stubEnv('TZ', zone)
    render(
      <TodayNextHardPoint
        entry={{
          id: 'mail:uid-1',
          source: 'mail',
          hot: false,
          title: '外出',
          startIso: '2026-03-08T00:00:00+00:00',
          endIso: '2026-03-09T00:00:00+00:00',
          allDay: true,
          multiDay: false
        }}
        nowMs={new Date(2026, 2, 8, 7).getTime()}
        pendingDecisions={0}
        onOpen={() => {}}
      />
    )
    const text = screen.getByTestId('today-next-hard-point').textContent
    expect(text).toContain('全天')
    expect(text).toContain('已经开始')
  })
})
