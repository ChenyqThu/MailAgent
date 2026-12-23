// @vitest-environment happy-dom
//
// 审批卡的键盘操作。核心是：新审批出现时不打断正在输入的人，也没有任何一下顺手的回车 / 空格 /
// 双击能变成批准；多张卡时按键只作用于焦点所在的那一张。

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { $getSelection } from 'lexical'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import { ApprovalActions, CardFrame } from '@shared/assistant/tools/_cardShell'
import { APPROVE_ARM_MS } from '@shared/assistant/tools/approvalKeyboard'
import { liveShortcutScopes } from '@shared/hooks/useKeymapShortcut'
import { focusTextInput } from '@shared/lib/focusTextInput'
import { caretOffset, mountLexicalEditor } from '../../../helpers/lexicalEditor'

await i18n.changeLanguage('zh-CN')

function setPlatform(platform: 'darwin' | 'win32' | null): void {
  if (platform === null) Reflect.deleteProperty(window, 'electron')
  else Object.assign(window, { electron: { process: { platform } } })
}

const approve = vi.fn()
const reject = vi.fn()

function Card({ name = '归档', reason = false }: { name?: string; reason?: boolean }) {
  return (
    <CardFrame title={name} phase="pending">
      <input aria-label={`${name}参数`} />
      <ApprovalActions
        onApprove={() => approve(name)}
        onReject={(text) => reject(name, text)}
        rejectReason={reason}
      />
    </CardFrame>
  )
}

/** 输入框和消息在同一个对话里；`show()` 让审批卡出现。 */
let show: () => void
function Thread({ dock = false, children }: { dock?: boolean; children?: React.ReactNode }) {
  const [shown, setShown] = useState(false)
  show = () => act(() => setShown(true))
  return (
    <div role={dock ? 'dialog' : undefined}>
      <div data-chat-thread>
        {shown ? (children ?? <Card />) : null}
        <textarea aria-label="消息" />
      </div>
      <button type="button">别处</button>
    </div>
  )
}

const composer = (): HTMLTextAreaElement => screen.getByLabelText<HTMLTextAreaElement>('消息')
const card = (name = '归档'): HTMLElement => screen.getByRole('group', { name })
const approveButton = (): HTMLElement => screen.getByRole('button', { name: '批准' })
/** 浏览器只在 keydown 没被拦下时才把回车变成点击。 */
function pressEnter(el: HTMLElement, init: KeyboardEventInit = {}): void {
  if (fireEvent.keyDown(el, { key: 'Enter', ...init }) && el instanceof HTMLButtonElement) {
    fireEvent.click(el)
  }
}
function pressSpace(el: HTMLElement): void {
  const down = fireEvent.keyDown(el, { key: ' ' })
  if (fireEvent.keyUp(el, { key: ' ' }) && down) fireEvent.click(el)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  setPlatform('darwin')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  setPlatform(null)
})
const settle = (): void => {
  vi.advanceTimersByTime(APPROVE_ARM_MS)
}

describe('新审批出现时的焦点', () => {
  test('输入框是空的：焦点移到卡片本身，不是「批准」', () => {
    render(<Thread />)
    composer().focus()
    show()
    expect(document.activeElement).toBe(card())
    expect(screen.getByText('有一项操作等你批准')).toBeTruthy()
  })

  test('输入框里有字（包括正在选词的拼音）：不动', () => {
    render(<Thread />)
    composer().focus()
    composer().value = 'ni hao'
    show()
    expect(document.activeElement).toBe(composer())
    expect(screen.getByText('有一项操作等你批准')).toBeTruthy()
  })

  test('焦点在别的控件上：不动', () => {
    render(<Thread />)
    screen.getByRole('button', { name: '别处' }).focus()
    show()
    expect(document.activeElement?.textContent).toBe('别处')
  })

  test('没有焦点：移到卡片；停靠的助手对话里不移，免得邮件列表收不到 J / K', () => {
    render(<Thread />)
    show()
    expect(document.activeElement).toBe(card())
    cleanup()
    render(<Thread dock />)
    show()
    expect(document.activeElement).toBe(document.body)
  })

  test('正在写上一张卡的拒绝理由：新卡不抢走', () => {
    render(
      <Thread>
        <Card name="新卡" />
      </Thread>
    )
    const { container } = render(<Card name="旧卡" reason />)
    document.querySelector('[data-chat-thread]')!.appendChild(container)
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    const reason = screen.getByLabelText('拒绝理由（可选）')
    reason.focus()
    show()
    expect(document.activeElement).toBe(reason)
  })
})

// AI 输入框是 Lexical 编辑器：它记着自己的光标，下一次更新时发现焦点不在输入框里，会自己要回来。
describe('AI 输入框是空的', () => {
  /** 发送后输入框清空、光标还在里面；然后审批卡出现。 */
  function sendThenShow() {
    render(<Thread />)
    const input = mountLexicalEditor('', document.querySelector<HTMLElement>('[data-chat-thread]')!)
    focusTextInput(input.root)
    expect(document.activeElement).toBe(input.root)
    show()
    return input
  }

  test('卡片拿到焦点后，输入框再怎么更新都不抢回去', () => {
    const { editor } = sendThenShow()
    expect(document.activeElement).toBe(card())
    editor.update(
      () => {
        const selection = $getSelection()
        if (selection) selection.dirty = true
      },
      { discrete: true }
    )
    expect(document.activeElement).toBe(card())
    act(() => void document.dispatchEvent(new Event('selectionchange')))
    expect(document.activeElement).toBe(card())
  })

  test('之后回到输入框：光标照常出现', () => {
    const { editor, root } = sendThenShow()
    focusTextInput(root)
    expect(document.activeElement).toBe(root)
    expect(caretOffset(editor)).toBe(0)
  })
})

describe('批准不能误触', () => {
  test('连按回车：输入框里的那几下和卡片上的都不算', () => {
    render(<Thread />)
    composer().focus()
    pressEnter(composer())
    show()
    pressEnter(card())
    pressEnter(card(), { repeat: true })
    settle()
    pressEnter(card())
    pressSpace(card())
    expect(approve).not.toHaveBeenCalled()
  })

  test('焦点刚移到按钮上就按：不算；停稳之后重新按才算', () => {
    render(<Card />)
    settle()
    approveButton().focus()
    pressEnter(approveButton())
    pressSpace(approveButton())
    expect(approve).not.toHaveBeenCalled()
    settle()
    pressEnter(approveButton(), { repeat: true })
    expect(approve).not.toHaveBeenCalled()
    pressEnter(approveButton())
    expect(approve).toHaveBeenCalledTimes(1)
  })

  test('停稳之后空格也能批准', () => {
    render(<Card />)
    approveButton().focus()
    settle()
    pressSpace(approveButton())
    expect(approve).toHaveBeenCalledTimes(1)
  })

  test('空格在别处按下、在按钮上松开：不算', () => {
    render(<Card />)
    approveButton().focus()
    settle()
    expect(fireEvent.keyUp(approveButton(), { key: ' ' })).toBe(false)
  })

  test('输入法选词的回车：不算', () => {
    render(<Card />)
    approveButton().focus()
    settle()
    pressEnter(approveButton(), { isComposing: true })
    pressEnter(approveButton(), { keyCode: 229 })
    expect(approve).not.toHaveBeenCalled()
  })

  test('鼠标：刚弹出的那一下和双击的第二下不算，正常单击算', () => {
    render(<Card />)
    fireEvent.click(approveButton(), { detail: 1 })
    settle()
    fireEvent.click(approveButton(), { detail: 2 })
    expect(approve).not.toHaveBeenCalled()
    fireEvent.click(approveButton(), { detail: 1 })
    expect(approve).toHaveBeenCalledTimes(1)
  })
})

describe('⌘⌫ 拒绝', () => {
  const pressReject = (el: HTMLElement, init: KeyboardEventInit = {}): boolean =>
    fireEvent.keyDown(el, { key: 'Backspace', metaKey: true, ...init })

  test('只作用于焦点所在的那一张', () => {
    render(
      <>
        <Card name="甲" />
        <Card name="乙" />
      </>
    )
    pressReject(card('乙'))
    expect(reject.mock.calls).toEqual([['乙', undefined]])
  })

  test('要填理由的先展开理由框，不直接拒绝', () => {
    render(<Card reason />)
    pressReject(card())
    expect(reject).not.toHaveBeenCalled()
    expect(screen.getByLabelText('拒绝理由（可选）')).toBeTruthy()
  })

  test('在输入框里是删除文字；长按、不带 ⌘ 都不算', () => {
    render(<Card />)
    expect(pressReject(screen.getByLabelText('归档参数'))).toBe(true)
    pressReject(card(), { repeat: true })
    pressReject(card(), { metaKey: false })
    expect(reject).not.toHaveBeenCalled()
  })

  test('Windows 上是 Ctrl', () => {
    setPlatform('win32')
    render(<Card />)
    pressReject(card())
    expect(reject).not.toHaveBeenCalled()
    pressReject(card(), { metaKey: false, ctrlKey: true })
    expect(reject).toHaveBeenCalledTimes(1)
  })
})

test('快捷键帮助只在有待批准的卡时列出这一组', () => {
  const { rerender } = render(<Card />)
  expect(liveShortcutScopes().has('approval')).toBe(true)
  rerender(
    <CardFrame title="归档" phase="done">
      {null}
    </CardFrame>
  )
  expect(liveShortcutScopes().has('approval')).toBe(false)
})
