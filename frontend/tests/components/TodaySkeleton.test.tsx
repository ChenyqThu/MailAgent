// @vitest-environment happy-dom
//
// 今日页骨架要和真实版面同形：节头没有图标块，第一组是卡片，宽窗下时间线列先占住宽度。

import { afterEach, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { TodayListSkeleton, TodayTimelineSkeleton } from '@shared/components/today/TodaySkeleton'

afterEach(cleanup)

test('节头不画图标块；第一组画卡片，第二组画分隔线行', () => {
  render(<TodayListSkeleton />)
  const sections = screen.getByTestId('today-list-skeleton').querySelectorAll('section')
  expect(sections).toHaveLength(2)
  for (const section of sections) {
    expect(section.firstElementChild?.querySelector('.size-5')).toBeNull()
  }
  const firstRow = sections[0]!.children[1]!
  const secondGroupRow = sections[1]!.children[1]!
  expect(firstRow.className).toContain('rounded-[var(--r-ctl)]')
  expect(firstRow.className).toContain('bg-[var(--surface-card)]')
  expect(secondGroupRow.className).toContain('border-b')
})

test('时间线占位与真实时间线列同宽、窄窗同样隐藏', () => {
  render(<TodayTimelineSkeleton />)
  const column = screen.getByTestId('today-timeline-skeleton')
  expect(column.className).toContain('w-[292px]')
  expect(column.className).toContain('hidden')
  expect(column.className).toContain('[@media(min-width:1360px)]:block')
})
