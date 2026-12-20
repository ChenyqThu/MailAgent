// @vitest-environment happy-dom
//
// 看板 tile 数的是事项，与点进去的清单同一单位；信号和提案的条数写在副文案里，悬停说明点了去哪。

import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { Matter, MatterAttentionSignal, MatterUpdate } from '@shared/api/types/matter'
import { MatterFocus } from '@shared/components/matters/MatterFocus'
import { moveBoardSignalFocus } from '@shared/components/matters/useMatterShortcuts'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'

await i18n.changeLanguage('zh-CN')
afterEach(() => {
  cleanup()
  __resetShortcutBus()
})

const matter = (id: number): Matter =>
  ({
    id,
    public_id: `MAT-000${id}`,
    title: `事项${id}`,
    tags: [],
    status: 'active',
    health: 'on_track',
    priority: 'p1',
    due_at: null,
    archived_at: null,
    deleted_at: null,
    created_at: 1,
    updated_at: 1
  }) as unknown as Matter

const signal = (id: number): MatterAttentionSignal =>
  ({
    id,
    matter_id: 1,
    kind: 'run_failed',
    state: 'open',
    severity: 'critical',
    why: `信号${id}`,
    matter: { public_id: 'MAT-0001' }
  }) as MatterAttentionSignal

test('一件事项挂两条信号：tile 显示 1，副文案写 2 条信号，点了跳到清单', () => {
  const onJump = vi.fn()
  render(
    <MatterFocus
      matters={[matter(1), matter(2)]}
      signals={[signal(1), signal(2)]}
      updates={
        new Map([
          [
            'MAT-0002',
            [
              { id: 7, review_status: 'pending', changes: [], change_count: 1, created_at: 1, summary: '' },
              { id: 8, review_status: 'pending', changes: [], change_count: 1, created_at: 1, summary: '' }
            ] as unknown as MatterUpdate[]
          ]
        ])
      }
      now={Date.now()}
      onSelect={vi.fn()}
      onReview={vi.fn()}
      onSignal={vi.fn()}
      onJump={onJump}
    />
  )
  const attention = screen.getByRole('button', {
    name: '1 需关注 · 2 条信号 · 在清单中查看需关注的事项'
  })
  expect(attention.textContent).toContain('2 条信号')
  const review = screen.getByRole('button', {
    name: '1 有待审阅提案 · 2 份提案 · 在清单中查看有待审阅提案的事项'
  })
  fireEvent.click(attention)
  fireEvent.click(review)
  expect(onJump.mock.calls).toEqual([['attn'], ['proposal']])
})

test('看板上 J/K 在信号行之间走；信号行没有处理、改期、忽略按钮，E/Z/D 什么都不做', () => {
  const onSignal = vi.fn()
  const onSelect = vi.fn()
  render(
    <MatterFocus
      matters={[matter(1)]}
      signals={[signal(1), signal(2)]}
      updates={new Map()}
      now={Date.now()}
      onSelect={onSelect}
      onReview={vi.fn()}
      onSignal={onSignal}
      onJump={vi.fn()}
    />
  )
  const rowOf = (text: string): Element => screen.getByText(text).closest('[data-board-signal]')!
  // J/K 由工作台的 mattersNavDown/Up 转过来。
  expect(moveBoardSignalFocus(1)).toBe(true)
  expect(rowOf('信号1').contains(document.activeElement)).toBe(true)
  for (const key of ['e', 'z', 'd']) fireEvent.keyDown(document.activeElement!, { key })
  expect(onSignal).not.toHaveBeenCalled()
  expect(rowOf('信号1').contains(document.activeElement)).toBe(true)
  // 提醒在事项页的「需要我」里作答（阶段 1B 契约 4.8）：看板上一个作答按钮都没有。
  for (const name of ['标为已处理', '稍后提醒', '忽略']) {
    expect(screen.queryAllByRole('button', { name })).toHaveLength(0)
  }
  // 行上只剩打开事项这一个入口。
  expect(rowOf('信号1').querySelectorAll('button')).toHaveLength(1)
  fireEvent.click(rowOf('信号1').querySelector('button')!)
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ public_id: 'MAT-0001' }))
})

test('待审阅提案的行只打开事项，不直接打开审阅弹窗', () => {
  const onSelect = vi.fn()
  const onReview = vi.fn()
  render(
    <MatterFocus
      matters={[matter(1), matter(2)]}
      signals={[]}
      updates={
        new Map([
          [
            'MAT-0002',
            [{ id: 7, review_status: 'pending', changes: [], change_count: 1, created_at: 1, summary: '' }] as unknown as MatterUpdate[]
          ]
        ])
      }
      now={Date.now()}
      onSelect={onSelect}
      onReview={onReview}
      onSignal={vi.fn()}
      onJump={vi.fn()}
    />
  )
  fireEvent.click(screen.getByText('事项2').closest('button')!)
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ public_id: 'MAT-0002' }))
  expect(onReview).not.toHaveBeenCalled()
})

const focusProps = (signals: MatterAttentionSignal[], onSignal = vi.fn()) => ({
  matters: [matter(1)],
  signals,
  updates: new Map<string, MatterUpdate[]>(),
  now: Date.now(),
  onSelect: vi.fn(),
  onReview: vi.fn(),
  onSignal,
  onJump: vi.fn()
})

test('信号原因按原因码组句；老信号没有原因码时回落 why', () => {
  render(
    <MatterFocus
      {...focusProps([
        {
          ...signal(1),
          kind: 'action_overdue',
          reason: { code: 'action_overdue', params: { days: 3, title: '发合同' } }
        },
        signal(2)
      ])}
    />
  )
  expect(screen.getByText('行动项「发合同」已逾期 3 天')).toBeTruthy()
  expect(screen.getByText('信号2')).toBeTruthy()
})

test('切到清单再回到看板：滚动位置和聚焦的信号行都还在', () => {
  const props = focusProps([signal(1), signal(2), signal(3)])
  const first = render(<MatterFocus {...props} />)
  const board = (): HTMLElement => document.querySelector('section')!
  board().scrollTop = 240
  fireEvent.scroll(board())
  ;(screen.getByText('信号2').closest('[data-board-signal]') as HTMLElement).focus()
  first.unmount()
  ;(document.activeElement as HTMLElement | null)?.blur()

  render(<MatterFocus {...props} />)
  expect(board().scrollTop).toBe(240)
  expect(document.activeElement?.getAttribute('data-board-signal')).toBe('MAT-0001#2')
})

test('⌘K 里没有处理信号的命令', async () => {
  const { useCommandContext } = await import('@shared/state/command-context')
  render(<MatterFocus {...focusProps([signal(1), signal(2)])} />)
  act(() => {
    ;(screen.getByText('信号1').closest('[data-board-signal]') as HTMLElement).focus()
  })
  const commands = useCommandContext
    .getState()
    .registrations.flatMap((registration) => registration.commands)
  expect(commands.filter((command) => command.id.startsWith('signal-'))).toEqual([])
  expect(
    commands.filter((command) => String(command.shortcut ?? '').startsWith('mattersSignal'))
  ).toEqual([])
})

