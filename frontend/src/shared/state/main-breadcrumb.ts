// 各页面报上来的「我现在是哪一页」（设置的分节名、日历的月份、报告的标题…）。标签条上没有这些
// 页面，名称只给前进后退的历史菜单用：同一个主菜单的几条记录靠它分清是哪一页。

import { useEffect } from 'react'
import { create } from 'zustand'

import type { NavDomain } from '@shared/navigation/registry'

export const useMainBreadcrumbs = create<Partial<Record<NavDomain, string | null>>>(() => ({}))

/** 页面声明自己的名称；`null` = 只用主菜单的名字就够。离开时收回。 */
export function useMainBreadcrumb(page: NavDomain, text: string | null): void {
  useEffect(() => {
    useMainBreadcrumbs.setState({ [page]: text })
    return () => useMainBreadcrumbs.setState({ [page]: undefined })
  }, [page, text])
}
