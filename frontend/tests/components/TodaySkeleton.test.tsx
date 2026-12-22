// @vitest-environment happy-dom
//
// 今日页骨架要和真实版面同形：节头没有图标块，行首是 20px 的圆，行高由行盒占住。

import { afterEach, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { TodayListSkeleton } from '@shared/components/today/TodaySkeleton'

afterEach(cleanup)

test('节头不画图标块；行首占位和真实行的头像同大小，两行文字各占一个行盒', () => {
  render(<TodayListSkeleton />)
  const sections = screen.getByTestId('today-list-skeleton').querySelectorAll('section')
  expect(sections).toHaveLength(2)
  for (const section of sections) {
    const [head, ...rows] = [...section.children]
    expect(head!.querySelector('.size-5')).toBeNull()
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.className).toContain('py-[7px]')
      expect(row.querySelector('.size-5.rounded-full')).toBeTruthy()
      expect(row.innerHTML).toContain('h-[var(--lh-body)]')
      expect(row.innerHTML).toContain('h-[var(--lh-aux)]')
    }
  }
})
