// @vitest-environment happy-dom
//
// StatusText、PageHeader、Surface：只读内容不冒充控件，标题和操作在读屏里找得到。

import { afterEach, describe, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { PageHeader } from '@shared/components/ui/PageHeader'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'

afterEach(cleanup)

describe('StatusText', () => {
  test('颜色和图标之外总有文字，图标不进读屏', () => {
    const { container } = render(<StatusText tone="fail">同步失败</StatusText>)
    expect(container.textContent).toBe('同步失败')
    expect(container.querySelector('svg')!.closest('[aria-hidden]')).toBeTruthy()
  })

  test('平常的状态默认没有图标，传 null 可以去掉自带的', () => {
    const plain = render(<StatusText>已完成</StatusText>)
    expect(plain.container.querySelector('[aria-hidden]')).toBeNull()
    const bare = render(
      <StatusText tone="warn" icon={null}>
        明天到期
      </StatusText>
    )
    expect(bare.container.querySelector('svg')).toBeNull()
  })
})

describe('PageHeader', () => {
  test('标题是一级标题，操作不算在标题名里', () => {
    render(
      <PageHeader title="群聊" description="3 个群" actions={<button type="button">新建</button>} />
    )
    expect(screen.getByRole('heading', { level: 1, name: '群聊' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建' })).toBeTruthy()
  })
})

describe('Surface', () => {
  test('只是一块底，不带角色；需要时能命名成分组', () => {
    const { rerender } = render(<Surface>内容</Surface>)
    expect(screen.queryByRole('group')).toBeNull()
    rerender(
      <Surface role="group" aria-label="通知">
        内容
      </Surface>
    )
    expect(screen.getByRole('group', { name: '通知' })).toBeTruthy()
  })
})
