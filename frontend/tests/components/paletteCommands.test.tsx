// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  matchesPaletteQuery,
  useRegisterPaletteCommands
} from '@shared/components/command/paletteCommands'
import { useCommandContext, type PaletteCommand } from '@shared/state/command-context'

function Page({
  scope = 'email',
  title = '这封邮件 · 合同',
  enabled,
  commands
}: {
  scope?: string
  title?: string
  enabled?: boolean
  commands: PaletteCommand[]
}): null {
  useRegisterPaletteCommands(scope, commands, { title, enabled })
  return null
}

const registrations = (): ReturnType<typeof useCommandContext.getState>['registrations'] =>
  useCommandContext.getState().registrations

afterEach(cleanup)

describe('useRegisterPaletteCommands', () => {
  it('挂载时登记，卸载时撤下', () => {
    const { unmount } = render(<Page commands={[{ id: 'a', label: '归档', run: vi.fn() }]} />)
    expect(registrations().map((r) => [r.title, r.commands.map((c) => c.id)])).toEqual([
      ['这封邮件 · 合同', ['a']]
    ])
    unmount()
    expect(registrations()).toEqual([])
  })

  it('执行的是最近一次渲染给的 run；内容没变时不重复写 store', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(<Page commands={[{ id: 'a', label: '归档', run: first }]} />)
    const before = registrations()
    rerender(<Page commands={[{ id: 'a', label: '归档', run: second }]} />)
    expect(registrations()).toBe(before)
    act(() => void registrations()[0].commands[0].run())
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('enabled=false 的命令不出现；整组 enabled=false 时撤下整组', () => {
    const commands = [
      { id: 'a', label: '归档', run: vi.fn() },
      { id: 'b', label: '关联到事项', enabled: false, run: vi.fn() }
    ]
    const { rerender } = render(<Page commands={commands} />)
    expect(registrations()[0].commands.map((c) => c.id)).toEqual(['a'])
    rerender(<Page commands={commands} enabled={false} />)
    expect(registrations()).toEqual([])
  })
})

describe('matchesPaletteQuery', () => {
  it.each([
    [['回复全部', 'reply all'], '全部', true],
    [['回复全部', 'reply all'], 'rep al', true],
    [['重新打开关闭的标签', 'reopen closed tab'], 'close tab', true],
    [['清空', 'cleared'], 'red', false],
    [['归档', 'archive'], '归档 reply', false]
  ])('%j 匹配「%s」= %s', (texts, query, expected) => {
    expect(matchesPaletteQuery(texts, query)).toBe(expected)
  })
})
