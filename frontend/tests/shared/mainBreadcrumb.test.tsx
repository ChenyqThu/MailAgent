// @vitest-environment happy-dom
//
// 页面报上来的「我现在是哪一页」（设置的分节、日历的月份…），给前进后退的历史菜单当名称。

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import type { NavDomain } from '@shared/navigation/registry'
import { useMainBreadcrumb, useMainBreadcrumbs } from '@shared/state/main-breadcrumb'

function Page({ domain, text }: { domain: NavDomain; text: string | null }): null {
  useMainBreadcrumb(domain, text)
  return null
}

const nameOf = (domain: NavDomain): string | null | undefined =>
  useMainBreadcrumbs.getState()[domain]

afterEach(cleanup)

describe('useMainBreadcrumb', () => {
  test('页内换了分节，名称跟着变；传 null = 只用主菜单的名字', () => {
    const { rerender } = render(<Page domain="settings" text="AI" />)
    expect(nameOf('settings')).toBe('AI')
    rerender(<Page domain="settings" text="通知" />)
    expect(nameOf('settings')).toBe('通知')
    rerender(<Page domain="settings" text={null} />)
    expect(nameOf('settings')).toBeNull()
  })

  test('离开后收回，换到的页面不会带着上一页的名称', () => {
    const { unmount } = render(<Page domain="settings" text="AI" />)
    render(<Page domain="calendar" text="2026 年 12 月" />)
    unmount()
    expect(nameOf('settings')).toBeUndefined()
    expect(nameOf('calendar')).toBe('2026 年 12 月')
  })
})
