// @vitest-environment happy-dom
//
// Sprint 5 §2.2 — EmailToolbar write button wiring.
//
// Verifies:
//   - onCreateDraft fires on the coral CTA
//   - 维护类操作收在「更多」里；onResync opens a confirm dialog; clicking 「先试跑」/「覆盖 Notion 页面」
//     dispatches with the correct dryRun flag
//   - pending flag disables the button + shows spinner (Loader2 → role=img)
//   - 已读按钮写下一步动作；旗标按钮三态，写现在的状态，提示写下一步
//   - 归档不可用时仍能聚焦，并读得到原因

import { beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { EmailToolbar, type TranslateStatus } from '../../src/shared/components/email/EmailToolbar'

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  cleanup()
})

/** 打开「更多」，点里面的一项。 */
function pickMore(name: RegExp): void {
  fireEvent.click(screen.getByRole('button', { name: '更多' }))
  fireEvent.click(screen.getByRole('menuitem', { name }))
}

describe('翻译', () => {
  const show = (
    status: TranslateStatus,
    onRetranslate?: () => void
  ): { onToggle: ReturnType<typeof vi.fn> } => {
    cleanup()
    const onToggle = vi.fn()
    render(<EmailToolbar translate={{ langIsEn: true, status, onToggle, onRetranslate }} />)
    return { onToggle }
  }

  test.each([
    ['idle', '翻译'],
    ['loading', '翻译中…'],
    ['translated', '显示原文'],
    ['translatedUnsaved', '显示原文'],
    ['original', '显示译文']
  ] as const)('%s：按钮写「%s」', (status, name) => {
    const { onToggle } = show(status)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  test('出错：只说失败和去哪里看，不在这里重试', () => {
    const { onToggle } = show('error')
    const btn = screen.getByRole('button', { name: '翻译失败 · 原因和重试在主题下面' })
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(btn)
    expect(onToggle).not.toHaveBeenCalled()
  })

  test('有译文时「更多」里才有「重新翻译」；翻译中点不了', () => {
    const more = (): void => void fireEvent.click(screen.getByRole('button', { name: '更多' }))
    show('idle')
    more()
    expect(screen.queryByRole('menuitem', { name: '重新翻译' })).toBeNull()

    const onRetranslate = vi.fn()
    show('translated', onRetranslate)
    pickMore(/重新翻译/)
    expect(onRetranslate).toHaveBeenCalledTimes(1)

    show('loading', onRetranslate)
    more()
    const item = screen.getByRole('menuitem', { name: '重新翻译' })
    expect(item.getAttribute('aria-disabled') ?? String((item as HTMLButtonElement).disabled)).toBe(
      'true'
    )
  })
})

describe('EmailToolbar — write button wiring', () => {
  // 「为此线程建立跟进 Agent」按钮 0812 移除：事项本身就是线程的跟进载体且更完整，
  // 左邻的「事项」按钮已提供"为此线程建立事项"。原用例连同功能一起删，不留焊死的空壳。
  test('起草回复 wiring —— clicking fires onCreateDraft once', () => {
    const onCreateDraft = vi.fn()
    render(<EmailToolbar onCreateDraft={onCreateDraft} />)
    const btn = screen.getByRole('button', { name: /起草回复/ })
    fireEvent.click(btn)
    expect(onCreateDraft).toHaveBeenCalledTimes(1)
  })

  test('draft button disabled + label flips while pending', () => {
    const onCreateDraft = vi.fn()
    render(<EmailToolbar onCreateDraft={onCreateDraft} draftState={{ pending: true }} />)
    const btn = screen.getByRole('button', { name: /草稿创建中/ })
    expect((btn as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(btn)
    expect(onCreateDraft).not.toHaveBeenCalled()
  })

  test('clicking 重新分析 fires onLlmRun once', () => {
    const onLlmRun = vi.fn()
    render(<EmailToolbar onLlmRun={onLlmRun} />)
    expect(screen.queryByRole('button', { name: /重新分析/ })).toBeNull()
    pickMore(/重新分析/)
    expect(onLlmRun).toHaveBeenCalledTimes(1)
  })

  test('clicking 重传 Notion opens confirm dialog, dry-run path dispatches with dryRun=true', () => {
    const onResync = vi.fn()
    render(<EmailToolbar onResync={onResync} />)
    pickMore(/覆盖 Notion 页面/)
    // Dialog mounted; the dry-run button is now in the DOM.
    const dryRunBtn = screen.getByRole('button', { name: '先试跑（不写入）' })
    fireEvent.click(dryRunBtn)
    expect(onResync).toHaveBeenCalledTimes(1)
    expect(onResync).toHaveBeenCalledWith({ dryRun: true })
  })

  test('confirm dialog 「覆盖 Notion 页面」 path dispatches with dryRun=false', () => {
    const onResync = vi.fn()
    render(<EmailToolbar onResync={onResync} />)
    pickMore(/覆盖 Notion 页面/)
    fireEvent.click(screen.getByRole('button', { name: '覆盖 Notion 页面' }))
    expect(onResync).toHaveBeenCalledWith({ dryRun: false })
  })

  test('confirm dialog "取消" closes without dispatching', () => {
    const onResync = vi.fn()
    render(<EmailToolbar onResync={onResync} />)
    pickMore(/覆盖 Notion 页面/)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onResync).not.toHaveBeenCalled()
    // Dialog is gone.
    expect(screen.queryByRole('button', { name: '覆盖 Notion 页面' })).toBeNull()
  })

  test('重传确认框关闭后，焦点回到「更多」', async () => {
    render(<EmailToolbar onResync={vi.fn()} />)
    pickMore(/覆盖 Notion 页面/)
    await waitFor(() =>
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    )
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '更多' }))
    )
  })

  test('重传、重跑进行中：菜单外面看得见，里面那一项点不了', () => {
    const onLlmRun = vi.fn()
    render(<EmailToolbar onLlmRun={onLlmRun} llmRunState={{ pending: true }} />)
    expect(screen.getByRole('status', { name: '正在分析…' })).toBeTruthy()
    pickMore(/正在分析/)
    expect(onLlmRun).not.toHaveBeenCalled()
  })

  test('hideStepper：不放「上一封 / 下一封」，其余按钮不变', () => {
    const names = (): string[] =>
      screen.getAllByRole('button').map((el) => el.getAttribute('aria-label') ?? '')
    render(<EmailToolbar onNext={vi.fn()} onPrev={vi.fn()} onMarkDone={vi.fn()} />)
    const all = names()
    expect(all).toEqual(expect.arrayContaining(['上一封', '下一封']))
    cleanup()
    render(<EmailToolbar onNext={vi.fn()} onPrev={vi.fn()} onMarkDone={vi.fn()} hideStepper />)
    expect(names()).toEqual(all.filter((name) => name !== '上一封' && name !== '下一封'))
  })

  test('列表两头的「上一封 / 下一封」：仍能聚焦，并说明为什么点不了', () => {
    render(<EmailToolbar onPrev={vi.fn()} />)
    const next = screen.getByRole('button', { name: '下一封 · 已经是最后一封' })
    expect(next.getAttribute('aria-disabled')).toBe('true')
    expect((next as HTMLButtonElement).disabled).toBe(false)
    fireEvent.focus(next)
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('已经是最后一封')
    const prev = screen.getByRole('button', { name: '上一封' })
    fireEvent.focus(prev)
    expect(
      [...document.querySelectorAll('[role="tooltip"]')].some((tip) => tip.textContent === '上一封K')
    ).toBe(true)
  })

  test('「更多」里有「移到…」，选了以后弹出文件夹菜单', () => {
    const setOpen = vi.fn()
    render(
      <EmailToolbar moveTo={{ open: false, setOpen, internalId: 7, onMove: vi.fn() }} />
    )
    pickMore(/移到/)
    expect(setOpen).toHaveBeenCalledWith(true)
  })

  test('已读按钮写点下去会怎样，不带「按下」的高亮', () => {
    const onToggleRead = vi.fn()
    const { rerender } = render(<EmailToolbar onToggleRead={onToggleRead} isRead={false} />)
    expect(screen.getByRole('button', { name: '标为已读' })).toBeTruthy()
    rerender(<EmailToolbar onToggleRead={onToggleRead} isRead={true} />)
    const btn = screen.getByRole('button', { name: '标为未读' })
    expect(btn.className).not.toContain('text-coral')
    expect(btn.getAttribute('aria-pressed')).toBeNull()
  })

  test('旗标按钮三态：写现在的状态，提示写下一步和 S 键', () => {
    const { rerender } = render(<EmailToolbar onToggleFlag={vi.fn()} flagState="none" />)
    // 提示里说明在前，键位单独在 kbd 里。
    const hintOf = (name: string): (string | null | undefined)[] => {
      const btn = screen.getByRole('button', { name })
      fireEvent.mouseEnter(btn.parentElement as HTMLElement)
      const tip = document.querySelector('[role="tooltip"]')
      const parts = [tip?.firstChild?.textContent, tip?.querySelector('kbd')?.textContent]
      fireEvent.mouseLeave(btn.parentElement as HTMLElement)
      return parts
    }
    expect(screen.getByRole('button', { name: '标旗' }).className).not.toContain('text-coral')
    rerender(<EmailToolbar onToggleFlag={vi.fn()} flagState="flagged" />)
    expect(screen.getByRole('button', { name: '已标旗 · 标记完成' }).className).toContain(
      'text-coral'
    )
    expect(hintOf('已标旗 · 标记完成')).toEqual(['标记完成', 'S'])
    rerender(<EmailToolbar onToggleFlag={vi.fn()} flagState="done" />)
    expect(hintOf('已完成 · 取消完成')).toEqual(['取消完成', 'S'])
  })

  test('宽屏下按钮已经显示文字：悬停只补键位，不重复文字', () => {
    const wide = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        width: 1280,
        height: 48,
        top: 0,
        left: 0,
        right: 1280,
        bottom: 48
      } as DOMRect)
    try {
      render(<EmailToolbar onToggleRead={vi.fn()} isRead={false} onMarkDone={vi.fn()} />)
      const btn = screen.getByRole('button', { name: '标为已读' })
      expect(btn.textContent).toContain('标为已读')
      expect(document.querySelector('[role="tooltip"]')).toBeNull()
      fireEvent.mouseEnter(btn.parentElement as HTMLElement)
      const tip = document.querySelector('[role="tooltip"]')
      expect(tip?.textContent).toBe('U')
      expect(tip?.querySelector('kbd')).not.toBeNull()
    } finally {
      wide.mockRestore()
    }
  })

  test('「标记完成」触发 onMarkDone；不再有「删除」按钮', () => {
    const onMarkDone = vi.fn()
    render(<EmailToolbar onMarkDone={onMarkDone} />)
    fireEvent.click(screen.getByRole('button', { name: '标记完成' }))
    expect(onMarkDone).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()
  })

  test('notionUrl renders a Notion button that opens in a new tab on click', () => {
    // Sprint 13 — aria-label changed from hardcoded "Notion" to translated
    // `toolbar.openNotion` ("在 Notion 打开") when EmailToolbar migrated to
    // the IconOnlyBtn primitive (single source: label drives both
    // aria-label and HoverTip text).
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<EmailToolbar notionUrl="https://notion.so/foo" />)
    pickMore(/在 Notion 打开/)
    expect(open).toHaveBeenCalledWith('https://notion.so/foo', '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  test('「更多」里能为这封邮件新建日程；没有日历界面时没有这一项', () => {
    const onCreateEvent = vi.fn()
    render(<EmailToolbar onCreateEvent={onCreateEvent} />)
    pickMore(/为这封邮件新建日程/)
    expect(onCreateEvent).toHaveBeenCalledTimes(1)
    cleanup()
    render(<EmailToolbar />)
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    expect(screen.queryByRole('menuitem', { name: /为这封邮件新建日程/ })).toBeNull()
  })

  test('还没同步到 Notion：「在 Notion 打开」点不了，并写明原因', () => {
    render(<EmailToolbar />)
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    const item = screen.getByRole('menuitem', { name: /在 Notion 打开/ })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    expect(item.textContent).toContain('尚未同步')
  })

  test('归档不可用（不传 onArchive）：看得出禁用，键盘仍能聚焦并读到原因', () => {
    render(<EmailToolbar />)
    const archive = screen.getByRole('button', { name: /^归档 · 邮件源为 Mail\.app 时不能归档/ })
    expect(archive.getAttribute('aria-disabled')).toBe('true')
    expect((archive as HTMLButtonElement).disabled).toBe(false)
    expect(archive.tabIndex).toBe(0)
    fireEvent.focus(archive)
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('可改用「标记完成」')
  })

  test('Sprint 13 — isImportant=true surfaces the ❗ passive indicator', () => {
    render(<EmailToolbar isImportant={true} />)
    // The indicator is a `<span role="img">`, not a button — clicking it
    // does nothing because the backend has no email.markImportant write.
    const indicator = screen.getByRole('img', { name: /重要/ })
    expect(indicator).toBeTruthy()
    expect(indicator.getAttribute('data-disabled')).toBe('')
  })

  test('Sprint 13 — isImportant=false hides the ❗ indicator entirely', () => {
    render(<EmailToolbar isImportant={false} />)
    expect(screen.queryByRole('img', { name: /重要/ })).toBeNull()
  })
})

describe('EmailToolbar — 「事项」捕获入口 (G-25 Q2=c)', () => {
  const matterProps = (
    overrides: Partial<{
      count: number
      state: 'unlinked' | 'single' | 'multiple'
      open: boolean
      onToggle(): void
      popover: React.ReactNode
    }> = {}
  ) =>
    ({
      count: 0,
      state: 'unlinked' as const,
      open: false,
      onToggle: vi.fn(),
      anchorRef: { current: null },
      ...overrides
    }) as const

  test('点击「事项」开合浮层（onToggle 交给 EmailDetail）', () => {
    const onToggle = vi.fn()
    render(<EmailToolbar matter={matterProps({ onToggle })} />)
    const btn = screen.getByRole('button', { name: /^事项$/ })
    expect(btn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(btn)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  test('它留在一级，紧挨「更多」，popover 槽随钮渲染', () => {
    render(
      <EmailToolbar
        matter={matterProps({ open: true, popover: <div data-testid="capture-popover" /> })}
      />
    )
    const buttons = screen.getAllByRole('button')
    const more = buttons.findIndex((b) => b.getAttribute('aria-label') === '更多')
    const matterBtn = buttons.findIndex((b) => /^事项$/.test(b.getAttribute('aria-label') ?? ''))
    expect(matterBtn).toBeGreaterThanOrEqual(0)
    expect(more).toBe(matterBtn + 1)
    expect(screen.getByTestId('capture-popover')).toBeTruthy()
    expect(buttons[matterBtn].getAttribute('aria-expanded')).toBe('true')
  })

  test('已关联时标「已在事项中」+ 多件时数量徽标 —— 用户侧的第一手查重信号', () => {
    render(<EmailToolbar matter={matterProps({ count: 3, state: 'multiple' })} />)
    const btn = screen.getByRole('button', { name: /^已在事项中$/ })
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('3')).toBeTruthy()
  })

  test('matters 未启用（不传 matter）→ 按钮根本不渲染', () => {
    render(<EmailToolbar onLlmRun={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /^事项$/ })).toBeNull()
  })
})

// task 08-27 P5 —— 「在新窗口打开」（Electron 轻窗）。EmailDetail 按
// canOpenDetachedWindow() 决定传不传 onOpenDetached：远程 web 没有第二窗口的概念，
// 那里应当**根本不渲染**这个钮，而不是渲染一个永远点不动的禁用占位。
describe('EmailToolbar —— 在新窗口打开', () => {
  test('传了 onOpenDetached → 钮在场且点击回调一次', () => {
    const onOpenDetached = vi.fn()
    render(<EmailToolbar onOpenDetached={onOpenDetached} />)
    pickMore(/在新窗口打开/)
    expect(onOpenDetached).toHaveBeenCalledTimes(1)
  })

  test('不传（web / 轻窗自身）→ 钮根本不渲染', () => {
    render(<EmailToolbar notionUrl="https://notion.so/x" />)
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    expect(screen.queryByRole('menuitem', { name: /在新窗口打开/ })).toBeNull()
    // 邻居仍在 —— 证明菜单本身渲染了，缺的只是这一项。
    expect(screen.getByRole('menuitem', { name: /在 Notion 打开/ })).toBeTruthy()
  })
})
