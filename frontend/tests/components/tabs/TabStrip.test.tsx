// @vitest-environment happy-dom
//
// 标签条（task 08-27-l4-tab-workspace P2 Lane U）。
//
// 钉的是 owner 最在意的观感面背后的**几何契约**：
//   1. 只显示当前主菜单自己的标签，没停在标签上时没有高亮；
//   2. 标签的渲染、激活切换、关闭、锁定琥珀点、空标题兜底；
//   3. morphing 滑动面的坐标 —— 错一个就和激活的标签对不上。
//
// happy-dom 没有 ResizeObserver，也不做布局（offset* 恒 0）——用可手动触发的
// FakeResizeObserver + defineProperty 喂几何（对照 tests/shared/SectionAnchorNav.test.tsx
// 的先例）。store 的持久化走 try/catch 静默降级，UI 测试不断言持久化，无需 stub。

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// ─── ResizeObserver 替身 ─────────────────────────────────────────────────────

const roInstances: FakeResizeObserver[] = []

class FakeResizeObserver {
  private readonly cb: ResizeObserverCallback

  constructor(cb: ResizeObserverCallback) {
    this.cb = cb
    roInstances.push(this)
  }

  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}

  /** 组件的 measure 直接读元素 offset*，entries 用不上，给空数组即可。 */
  trigger(): void {
    this.cb([], this as unknown as ResizeObserver)
  }
}

vi.stubGlobal('ResizeObserver', FakeResizeObserver)

import i18n from '../../../src/shared/i18n'
import { TabStrip } from '@shared/components/tabs/TabStrip'
import { useTabSearch } from '@shared/state/search-session'
import { selectActiveId, useTabWorkspace } from '@shared/state/tab-workspace'
import {
  _resetTabBridgeForTest,
  saveObjectTabDraft,
  useTabCloseGuard
} from '@shared/state/tab-workspace-bridge'

await i18n.changeLanguage('zh-CN')

const activeId = (): string | null => selectActiveId(useTabWorkspace.getState())

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  roInstances.length = 0
  useTabSearch.getState().setQuery('')
  useTabWorkspace.setState({
    tabs: [],
    domain: 'mail',
    selected: {},
    maxTabs: 8
  })
  _resetTabBridgeForTest()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 喂标签条的实测宽度并触发 RO。可见的滚动区 = 整条减去右端留白和「新标签页」（12 + 22）。 */
function wireGeometry(container: HTMLElement, width = 600): HTMLElement {
  const strip = container.querySelector('.tstrip')
  const scroll = container.querySelector('.tstrip-scroll')
  if (!(strip instanceof HTMLElement) || !(scroll instanceof HTMLElement)) {
    throw new Error('标签条不在')
  }
  const content = (): number => {
    const n = scroll.querySelectorAll('[role="tab"]').length
    const w = parseFloat(scroll.querySelector<HTMLElement>('[role="tab"]')?.style.width ?? '0')
    return 24 + n * (w + 2) - 2
  }
  Object.defineProperty(strip, 'offsetWidth', { value: width, configurable: true })
  Object.defineProperty(scroll, 'clientWidth', {
    get: () => Math.min(width - 34, content()),
    configurable: true
  })
  Object.defineProperty(scroll, 'scrollWidth', { get: content, configurable: true })
  triggerResize()
  return scroll
}

function triggerResize(): void {
  act(() => {
    for (const ro of roInstances) ro.trigger()
  })
}

function surface(container: HTMLElement): HTMLElement {
  const el = container.querySelector('.tstrip-surface')
  if (!(el instanceof HTMLElement)) throw new Error('.tstrip-surface 不在')
  return el
}

describe('TabStrip — 只有当前主菜单的标签', () => {
  test('切主菜单换一组；没停在标签上时没有高亮，「新标签页」仍在末尾', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('matter', 1, '供应商合同')
      useTabWorkspace.getState().openTab('email', 1, '周报确认')
      useTabWorkspace.getState().openTab('email', 2, '发版安排')
    })
    expect(screen.getAllByRole('tab').map((el) => el.textContent)).toEqual(['周报确认', '发版安排'])

    act(() => useTabWorkspace.getState().showDomainHome('mail'))
    wireGeometry(container)
    expect(screen.queryByRole('tab', { selected: true })).toBeNull()
    expect(container.querySelector('.tstrip-surface')).toBeNull()

    act(() => useTabWorkspace.getState().enterDomain('chats'))
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.getByRole('button', { name: '新标签页' })).toBeTruthy()
  })

  test('没有标签的主菜单里打开内置浏览器：只有它自己，没有「新标签页」', () => {
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, '周报确认')
      useTabWorkspace.getState().enterDomain('teams')
      useTabWorkspace.getState().openSingleton('browser', '审批系统')
    })
    render(<TabStrip />)
    expect(screen.getAllByRole('tab').map((el) => el.textContent)).toEqual(['审批系统'])
    expect(screen.queryByRole('button', { name: '新标签页' })).toBeNull()
  })
})

describe('TabStrip — 对象标签', () => {
  test('渲染 store 里的全部标签（maxTabs 内），点击切换激活', () => {
    render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, '周报确认')
      useTabWorkspace.getState().openTab('email', 2, '供应商合同')
    })
    const tabsEls = screen.getAllByRole('tab')
    expect(tabsEls.length).toBe(2)
    // 最后打开的是激活的那个
    expect(tabsEls[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.click(tabsEls[0])
    expect(activeId()).toBe('email:1')
    expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true')
  })

  test('开满 maxTabs 个都渲染', () => {
    render(<TabStrip />)
    act(() => {
      for (let i = 1; i <= 8; i++) useTabWorkspace.getState().openTab('email', i, `邮件 ${i}`)
    })
    expect(screen.getAllByRole('tab').length).toBe(8)
  })

  test('关闭钮关掉对应标签，不冒泡成激活', () => {
    render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, '周报确认')
      useTabWorkspace.getState().openTab('email', 2, '供应商合同')
    })
    const closes = screen.getAllByRole('button', { name: '关闭标签' })
    expect(closes.length).toBe(2)
    fireEvent.click(closes[0]) // 关第一个（非激活）
    const state = useTabWorkspace.getState()
    expect(state.tabs.map((tb) => tb.id)).toEqual(['email:2'])
    expect(activeId()).toBe('email:2')
  })

  test('邮件保留态用 pin，不叠加独立锁定标记', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, '写一半的回复')
      useTabWorkspace.getState().openTab('email', 2, '只是看看')
      useTabWorkspace.getState().updateTab('email:1', { locked: true })
    })
    expect(container.querySelectorAll('.ttab-lock').length).toBe(0)
    expect(container.querySelectorAll('.ttab-pin[aria-pressed="true"]').length).toBe(2)
  })

  test('没保留的标签不留图钉的位置；宽度够时图钉盖在标题上，压窄后不出现，右键菜单仍能保留', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      for (let i = 1; i <= 6; i++)
        useTabWorkspace.getState().openTab('email', i, `邮件 ${i}`, i === 1)
    })
    wireGeometry(container, 1400)
    expect(container.querySelectorAll('.ttab-pin:not(.ttab-pin-over)')).toHaveLength(1)
    expect(container.querySelectorAll('.ttab-pin-over')).toHaveLength(5)

    wireGeometry(container, 700)
    expect(container.querySelectorAll('.ttab-pin:not(.ttab-pin-over)')).toHaveLength(1)
    expect(container.querySelectorAll('.ttab-pin-over')).toHaveLength(0)
    fireEvent.contextMenu(screen.getAllByRole('tab')[1])
    fireEvent.click(screen.getByRole('menuitem', { name: '保留标签' }))
    expect(container.querySelectorAll('.ttab-pin')).toHaveLength(2)
  })

  test('AI 对话里有没发出去的字：画锁定点', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('chat', 1, '续约')
      useTabWorkspace.getState().openTab('chat', 2, '周报')
      saveObjectTabDraft('chat', 1, { text: '写到一半' })
    })
    expect(container.querySelectorAll('.ttab-lock')).toHaveLength(1)
    expect(screen.getAllByRole('tab')[0].querySelector('.ttab-lock')).not.toBeNull()
  })

  test('空标题（deeplink 先开着）显示未命名兜底文案', () => {
    render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('matter', 9)
    })
    expect(screen.getAllByRole('tab')[0].textContent).toContain('未命名')
  })

  test('搜索标签显示正在搜的词；没有在搜、或在找命令时是「新标签页」，不读快照', () => {
    render(<TabStrip />)
    act(() => {
      // 快照故意塞别的字 —— 渲染必须无视它（切语言即时跟的前提）。
      useTabWorkspace.getState().openSingleton('search', '快照里的旧标题')
    })
    const tab = screen.getAllByRole('tab')[0]
    expect(tab.textContent).toContain('新标签页')
    expect(tab.textContent).not.toContain('快照里的旧标题')
    act(() => useTabSearch.getState().setQuery('预算 '))
    expect(tab.querySelector('.ttab-title')!.textContent).toBe('预算')
    act(() => useTabSearch.getState().setQuery('/归档'))
    expect(tab.querySelector('.ttab-title')!.textContent).toBe('新标签页')
    // 可关（⌘W / 关闭钮），与对象标签同款
    expect(screen.getAllByRole('button', { name: '关闭标签' })).toHaveLength(1)
  })
})

describe('TabStrip — 资料库的文件标签', () => {
  test('可以保留；有没保存的草稿时画改动点；事项和 AI 对话没有保留钮', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('file', 1, '合同.md', false)
      useTabWorkspace.getState().updateTab('file:1', { locked: true })
    })
    wireGeometry(container)
    expect(container.querySelectorAll('.ttab-dirty')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '保留标签' }))
    expect(useTabWorkspace.getState().tabs[0].pinned).toBe(true)

    for (const kind of ['matter', 'chat'] as const) {
      act(() => void useTabWorkspace.getState().openTab(kind, 1, 'x'))
      expect(container.querySelector('.ttab-pin')).toBeNull()
    }
  })
})

describe('TabStrip — 「+」新标签页钮', () => {
  test('点击开搜索单例并激活；再点只激活不重复开', () => {
    render(<TabStrip />)
    const plus = screen.getByRole('button', { name: '新标签页' })
    fireEvent.click(plus)
    expect(useTabWorkspace.getState().tabs.map((tb) => tb.id)).toEqual(['search:0'])
    expect(activeId()).toBe('search:0')
    act(() => {
      useTabWorkspace.getState().showDomainHome('mail')
    })
    fireEvent.click(plus)
    expect(useTabWorkspace.getState().tabs).toHaveLength(1)
    expect(activeId()).toBe('search:0')
  })

  test('钮紧跟在滚动区后面、不在滚动区里：标签放不下时它不跟着滚走', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, 'A')
      useTabWorkspace.getState().openTab('email', 2, 'B')
    })
    const plus = container.querySelector('.tstrip-plus')
    expect(plus).not.toBeNull()
    expect(plus?.closest('.tstrip-scroll')).toBeNull()
    expect(plus?.previousElementSibling).toBe(container.querySelector('.tstrip-view'))
  })
})

describe('TabStrip — morphing 滑动面', () => {
  test('对象标签激活：面滑到对应格（宽度按容器实测 clamp 148-190）', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, 'A')
      useTabWorkspace.getState().openTab('email', 2, 'B')
    })
    // n=2 ⇒ floor((600 - 34 - 24 - 2)/2) = 270 → 190
    wireGeometry(container)
    const surf = surface(container)
    // 激活的是第二个：12 + 1×(190+2)
    expect(surf.style.left).toBe('204px')
    expect(surf.style.width).toBe('190px')
    // 对象标签本体吃同一个 tabW
    expect(screen.getAllByRole('tab')[0].style.width).toBe('190px')
  })

  test('滑动面和标签在同一个滚动内容里', () => {
    const { container } = render(<TabStrip />)
    act(() => void useTabWorkspace.getState().openTab('email', 1, 'A'))
    wireGeometry(container)
    expect(surface(container).parentElement).toBe(screen.getByRole('tab').parentElement)
    expect(surface(container).parentElement?.parentElement?.className).toBe('tstrip-scroll')
  })
})

describe('TabStrip — 放不下时横向滚动', () => {
  /** 8 个标签、600 宽：每个 148，内容 1222 宽，看得见 566。 */
  function openEight(container: HTMLElement): HTMLElement {
    act(() => {
      for (let i = 1; i <= 8; i++) useTabWorkspace.getState().openTab('email', i, `邮件 ${i}`)
    })
    return wireGeometry(container)
  }
  const activate = (i: number): void =>
    act(() => useTabWorkspace.getState().activateTab(`email:${i}`))
  /** 第 i 个标签（从 1 数）整个露在两侧渐隐之外。 */
  function fullyVisible(scroll: HTMLElement, i: number): boolean {
    const left = 12 + (i - 1) * 150 - scroll.scrollLeft
    return left >= 28 && left + 148 <= scroll.clientWidth - 28
  }
  const scrollTo = (scroll: HTMLElement, left: number): void => {
    scroll.scrollLeft = left
    fireEvent.scroll(scroll)
  }

  test('标签不再压窄，停在最小宽度；滚动范围当场就够', () => {
    const { container } = render(<TabStrip />)
    openEight(container)
    expect(screen.getAllByRole('tab').map((el) => el.style.width)).toEqual(Array(8).fill('148px'))
    expect(container.querySelector<HTMLElement>('.tstrip-tabs')!.style.minWidth).toBe('1222px')
  })

  test('当前标签换了就滚到看得见的地方；已经看得见的不动', () => {
    const { container } = render(<TabStrip />)
    const scroll = openEight(container)
    activate(4)
    expect(fullyVisible(scroll, 4)).toBe(true)
    const settled = scroll.scrollLeft
    activate(5)
    activate(4)
    expect(fullyVisible(scroll, 4)).toBe(true)
    activate(1)
    expect(scroll.scrollLeft).toBe(0)
    expect(settled).toBeGreaterThan(0)
  })

  test('用户自己滚开之后，改标题、挪别的标签、关别的标签都不把他拽回来', () => {
    const { container } = render(<TabStrip />)
    const scroll = openEight(container)
    activate(1)
    scrollTo(scroll, 500)
    act(() => useTabWorkspace.getState().updateTab('email:1', { title: '新标题' }))
    act(() => useTabWorkspace.getState().reorderTab('email:8', 0))
    act(() => useTabWorkspace.getState().closeTab('email:7'))
    expect(scroll.scrollLeft).toBe(500)
  })

  test('键盘移焦点、挪位置：焦点所在的标签跟着滚进来', () => {
    const { container } = render(<TabStrip />)
    const scroll = openEight(container)
    activate(1)
    fireEvent.keyDown(document.body, { key: 'Tab' })
    act(() => screen.getAllByRole('tab')[0].focus())
    for (let i = 0; i < 5; i++) fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect((document.activeElement as HTMLElement).dataset.stripKey).toBe('email:6')
    expect(fullyVisible(scroll, 6)).toBe(true)
    for (let i = 0; i < 4; i++)
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft', shiftKey: true })
    expect((document.activeElement as HTMLElement).dataset.stripKey).toBe('email:6')
    expect(fullyVisible(scroll, 2)).toBe(true)
  })

  test('窗口变窄把当前标签挤出去了：滚回看得见的地方', () => {
    const { container } = render(<TabStrip />)
    openEight(container)
    const wide = wireGeometry(container, 900)
    activate(5)
    expect(fullyVisible(wide, 5)).toBe(true)
    const narrow = wireGeometry(container, 500)
    expect(fullyVisible(narrow, 5)).toBe(true)
  })

  test('哪一侧还有被遮住的标签，哪一侧有提示', () => {
    const { container } = render(<TabStrip />)
    const scroll = openEight(container)
    const sides = (): boolean[] =>
      ['data-hidden-left', 'data-hidden-right'].map((a) => scroll.parentElement!.hasAttribute(a))
    scrollTo(scroll, 0)
    expect(sides()).toEqual([false, true])
    scrollTo(scroll, 300)
    expect(sides()).toEqual([true, true])
    scrollTo(scroll, 1222 - 566)
    expect(sides()).toEqual([true, false])
    wireGeometry(container, 1600)
    scrollTo(scroll, 0)
    expect(sides()).toEqual([false, false])
  })

  test('滚轮上下滚时横着走，触控板横着滚的不管；放得下时不拦滚轮', () => {
    const { container } = render(<TabStrip />)
    const scroll = openEight(container)
    scrollTo(scroll, 100)
    const wheel = (deltaX: number, deltaY: number): boolean => {
      const e = new WheelEvent('wheel', { deltaX, deltaY, bubbles: true, cancelable: true })
      scroll.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(wheel(0, 60)).toBe(true)
    expect(scroll.scrollLeft).toBe(160)
    expect(wheel(60, 3)).toBe(false)
    expect(scroll.scrollLeft).toBe(160)
    wireGeometry(container, 1600)
    expect(wheel(0, 60)).toBe(false)
  })
})

describe('TabStrip — 改动点与关闭守卫（dogfood 波3）', () => {
  test('draft.dirty 的 email 标签渲染改动点；与锁定点互斥，dirty 优先', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, '写一半的草稿')
      useTabWorkspace.getState().openTab('email', 2, '聊过的邮件')
      // dirty 快照在场（真实链路里 live 写快照 + recompute 会顺带 locked=true）
      useTabWorkspace.getState().updateTab('email:1', {
        draft: { kind: 'compose', dirty: true },
        locked: true,
        pinned: false
      })
      useTabWorkspace.getState().updateTab('email:2', { locked: true })
    })
    // email:1 dirty+locked → 只画 dirty 点；email:2 只 locked → 琥珀点
    expect(container.querySelectorAll('.ttab-dirty').length).toBe(1)
    expect(container.querySelectorAll('.ttab-lock').length).toBe(0)
    expect(screen.getByTitle('有未保存的修改')).toBeTruthy()
  })

  test('× 对 dirty 草稿标签走关闭守卫：不直接关，先激活 + 挂起请求', () => {
    render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, '草稿')
      useTabWorkspace.getState().openTab('email', 2, '别的')
      useTabWorkspace.getState().updateTab('email:1', { draft: { kind: 'compose', dirty: true } })
    })
    const closes = screen.getAllByRole('button', { name: '关闭标签' })
    fireEvent.click(closes[0]) // × 第一个（dirty、非激活）
    const state = useTabWorkspace.getState()
    expect(state.tabs.some((t) => t.id === 'email:1')).toBe(true)
    expect(activeId()).toBe('email:1')
    expect(useTabCloseGuard.getState().pending?.tabId).toBe('email:1')
  })
})

describe('TabStrip — 键盘、中键和右键菜单', () => {
  function openThree(): HTMLElement[] {
    render(<TabStrip />)
    act(() => {
      for (let i = 1; i <= 3; i++) useTabWorkspace.getState().openTab('email', i, `邮件 ${i}`)
      for (let i = 1; i <= 3; i++)
        useTabWorkspace.getState().updateTab(`email:${i}`, { pinned: false })
      useTabWorkspace.getState().activateTab('email:2')
    })
    return screen.getAllByRole('tab')
  }
  /** 键盘把焦点移进来。 */
  function tabInto(el: HTMLElement): void {
    fireEvent.keyDown(document.body, { key: 'Tab' })
    act(() => el.focus())
  }
  const ids = (): string[] => useTabWorkspace.getState().tabs.map((t) => t.id)

  test('整条只有一个 Tab 停靠点，落在当前标签上', () => {
    const tabs = openThree()
    const strip = screen.getByRole('tablist')
    expect([...strip.querySelectorAll('[tabindex="0"]')]).toEqual([tabs[1]])
  })

  test('方向键和 Home / End 移动焦点但不切换标签，Enter 才切换', () => {
    const tabs = openThree()
    tabInto(tabs[1])
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabs[2])
    expect(activeId()).toBe('email:2')
    fireEvent.keyDown(tabs[2], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '新标签页' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(tabs[0])
    fireEvent.keyDown(tabs[0], { key: 'Enter' })
    expect(activeId()).toBe('email:1')
  })

  test('Delete 关掉焦点所在的标签，焦点移到补上来的那个，按键不外传', () => {
    const outer = vi.fn()
    document.addEventListener('keydown', outer)
    const tabs = openThree()
    tabInto(tabs[1])
    outer.mockClear()
    fireEvent.keyDown(tabs[1], { key: 'Delete' })
    document.removeEventListener('keydown', outer)
    expect(ids()).toEqual(['email:1', 'email:3'])
    expect((document.activeElement as HTMLElement).dataset.stripKey).toBe('email:3')
    expect(outer).not.toHaveBeenCalled()
  })

  test('用鼠标点出来的焦点不接管方向键和删除键', () => {
    const tabs = openThree()
    fireEvent.pointerDown(tabs[1])
    act(() => tabs[1].focus())
    fireEvent.keyDown(tabs[1], { key: 'Delete' })
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' })
    expect(ids()).toHaveLength(3)
    expect(document.activeElement).toBe(tabs[1])
  })

  test('鼠标点出来的焦点，切到别的窗口再回来也不接管删除键', () => {
    const tabs = openThree()
    fireEvent.pointerDown(tabs[1])
    act(() => tabs[1].focus())
    fireEvent.keyDown(tabs[1], { key: 'Meta', metaKey: true })
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    fireEvent.blur(tabs[1])
    hasFocus.mockRestore()
    fireEvent.focus(tabs[1])
    fireEvent.keyDown(tabs[1], { key: 'Delete' })
    expect(ids()).toHaveLength(3)
  })

  test('菜单开着时标签被关掉：重新打开这个标签，菜单不会自己弹出来', async () => {
    const tabs = openThree()
    fireEvent.contextMenu(tabs[1])
    act(() => useTabWorkspace.getState().closeTab('email:2'))
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
    act(() => useTabWorkspace.getState().openTab('email', 2, '邮件 2'))
    expect(screen.queryByRole('menuitem')).toBeNull()
  })

  test('中键关标签；有未保存内容的仍走关闭确认', () => {
    const tabs = openThree()
    act(() =>
      useTabWorkspace.getState().updateTab('email:3', { draft: { kind: 'compose', dirty: true } })
    )
    fireEvent(tabs[0], new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    expect(ids()).toEqual(['email:2', 'email:3'])
    fireEvent(tabs[2], new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    expect(ids()).toEqual(['email:2', 'email:3'])
    expect(useTabCloseGuard.getState().pending?.tabId).toBe('email:3')
  })

  test('右键菜单：保留、关闭其他、重新打开关闭的标签', () => {
    const tabs = openThree()
    act(() => useTabWorkspace.setState({ closedStack: [] }))
    fireEvent.contextMenu(tabs[1])
    expect(
      screen.getByRole('menuitem', { name: /重新打开关闭的标签/ }).hasAttribute('disabled') ||
        screen
          .getByRole('menuitem', { name: /重新打开关闭的标签/ })
          .getAttribute('aria-disabled') === 'true'
    ).toBe(true)
    fireEvent.click(screen.getByRole('menuitem', { name: '保留标签' }))
    expect(useTabWorkspace.getState().tabs[1].pinned).toBe(true)

    fireEvent.contextMenu(tabs[0])
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭其他标签' }))
    expect(ids()).toEqual(['email:1', 'email:2'])
    expect(activeId()).toBe('email:2')

    fireEvent.contextMenu(screen.getAllByRole('tab')[0])
    fireEvent.click(screen.getByRole('menuitem', { name: /重新打开关闭的标签/ }))
    expect(ids()).toContain('email:3')
  })

  test('Shift+F10 也能打开菜单', () => {
    const tabs = openThree()
    tabInto(tabs[1])
    fireEvent.keyDown(tabs[1], { key: 'F10', shiftKey: true })
    expect(screen.getByRole('menuitem', { name: /^关闭标签/ })).not.toBeNull()
  })

  test('Shift+← / → 把焦点所在的标签左右挪一格，焦点跟着它；到头不动', () => {
    const tabs = openThree()
    tabInto(tabs[1])
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight', shiftKey: true })
    expect(ids()).toEqual(['email:1', 'email:3', 'email:2'])
    expect((document.activeElement as HTMLElement).dataset.stripKey).toBe('email:2')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight', shiftKey: true })
    expect(ids()).toEqual(['email:1', 'email:3', 'email:2'])
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft', shiftKey: true })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft', shiftKey: true })
    expect(ids()).toEqual(['email:2', 'email:1', 'email:3'])
    expect((document.activeElement as HTMLElement).dataset.stripKey).toBe('email:2')
    // 挪位置不切换标签。
    expect(activeId()).toBe('email:2')
  })

  test('右键菜单里也能左移、右移；到头的那一项不可用', () => {
    const tabs = openThree()
    fireEvent.contextMenu(tabs[0])
    const left = screen.getByRole('menuitem', { name: /^向左移/ })
    expect(left.hasAttribute('disabled') || left.getAttribute('aria-disabled') === 'true').toBe(
      true
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /^向右移/ }))
    expect(ids()).toEqual(['email:2', 'email:1', 'email:3'])
  })
})

// setup.ts 全局强制 reduce（组件测试断言最终 DOM）—— 本组测的就是动画中间态，
// 按 setup.ts 注释的约定自行覆盖 matchMedia（useExitAnimation.test 同款先例）。
describe('TabStrip — 开合动效（dogfood 轮4：关闭收缩淡出 / 新开长出 / 原位换身不播）', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    vi.useRealTimers()
  })

  test('关闭：标签先以幽灵态留在 DOM（.ttab-closing，宽 0、退出 a11y 树），到点卸载', () => {
    vi.useFakeTimers()
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, 'A')
      useTabWorkspace.getState().openTab('email', 2, 'B')
    })
    act(() => {
      useTabWorkspace.getState().closeTab('email:1')
    })
    const ghost = container.querySelector('.ttab-closing')
    expect(ghost).not.toBeNull()
    expect((ghost as HTMLElement).style.width).toBe('0px')
    expect(ghost?.getAttribute('aria-hidden')).toBe('true')
    // 幽灵不是 tab：可交互序列只剩 email:2
    expect(screen.getAllByRole('tab')).toHaveLength(1)
    act(() => {
      vi.runAllTimers()
    })
    expect(container.querySelector('.ttab-closing')).toBeNull()
  })

  test('新开：入场标签带 .ttab-enter（从 0 宽长出）；挂载时的存量标签不播', () => {
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, 'A')
    })
    const { container } = render(<TabStrip />)
    // boot 存量：直接入列，不闪一排入场动画
    expect(container.querySelector('.ttab-enter')).toBeNull()
    act(() => {
      useTabWorkspace.getState().openTab('email', 2, 'B')
    })
    const entering = container.querySelectorAll('.ttab-enter')
    expect(entering).toHaveLength(1)
    expect(entering[0].textContent).toContain('B')
  })

  test('满员驱逐 = 幽灵收缩 + 新标签长出同帧并存（静默驱逐的观感面）', () => {
    vi.useFakeTimers()
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().setMaxTabs(4)
      for (let i = 1; i <= 4; i++) {
        useTabWorkspace.getState().openTab('email', i, `邮件 ${i}`)
        useTabWorkspace.getState().updateTab(`email:${i}`, { pinned: false })
      }
    })
    // 先让这一批的入场标记到点摘除，隔离出「第 5 个」这次开合
    act(() => {
      vi.runAllTimers()
    })
    expect(container.querySelector('.ttab-enter')).toBeNull()
    act(() => {
      useTabWorkspace.getState().openTab('email', 5, '邮件 5')
    })
    const ghost = container.querySelector('.ttab-closing')
    expect(ghost?.textContent).toContain('邮件 1')
    const entering = container.querySelectorAll('.ttab-enter')
    expect(entering).toHaveLength(1)
    expect(entering[0].textContent).toContain('邮件 5')
  })

  test('原位换目标（J/K 的 replaceActiveTab）不播动画：无幽灵、无入场', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().browseTab('email', 1, 'A')
    })
    act(() => {
      useTabWorkspace.getState().replaceActiveTab('email', 2, 'B')
    })
    expect(container.querySelector('.ttab-closing')).toBeNull()
    // openTab('email',1) 播过的入场标记在换身时一并清掉（换身不是新开）
    expect(container.querySelector('.ttab-enter')).toBeNull()
    expect(screen.getAllByRole('tab')[0].textContent).toContain('B')
  })

  test('幽灵期间重开同一目标（⌘⇧T 秒回）：幽灵让位，存活序与 store 一致', () => {
    vi.useFakeTimers()
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, 'A')
      useTabWorkspace.getState().openTab('email', 2, 'B')
    })
    act(() => {
      useTabWorkspace.getState().closeTab('email:1')
    })
    expect(container.querySelector('.ttab-closing')).not.toBeNull()
    act(() => {
      useTabWorkspace.getState().reopenLastClosed()
    })
    // 同一个 id 不能一边是幽灵一边是活标签 —— 幽灵当场让位（含定时器取消）
    expect(container.querySelector('.ttab-closing')).toBeNull()
    const tabsEls = screen.getAllByRole('tab')
    expect(tabsEls).toHaveLength(2)
    // store 序 = [email:2, email:1]（重开走 append）——渲染序必须跟 store，滑动面才指得对格
    expect(tabsEls[0].textContent).toContain('B')
    expect(tabsEls[1].textContent).toContain('A')
    act(() => {
      vi.runAllTimers()
    })
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })
})

// ── P5 拖拽排序落位 ─────────────────────────────────────────────────────────
//
// 🔴 happy-dom 局限如实声明：dnd-kit 的真实拖拽（PointerSensor 8px 阈值起拖 →
// closestCenter 碰撞 → transform 位移）依赖真实布局测量（getBoundingClientRect），
// happy-dom 全返回 0 —— 模拟 pointer 事件序列只会得到「永不越阈 / 永无 over」的
// 假交互，不造假断言。这里测的是落位那一帧的结果链：store 重排 → 渲染序镜像
// store（diffStripItems 的重排兜底）→ 滑动面/断口坐标跟新 index 走。拖拽手势本身
// （含拖拽期间的乐观顺序投影、与 TitleBar app-region drag 的交互）是装机验证项。
// 纯重排 removed/added 恒为空 ⇒ 动画类断言是护栏，**承重的是顺序与坐标**。

describe('TabStrip — 拖拽排序落位（P5）', () => {
  test('store 重排后渲染序镜像 store，不产幽灵/入场（落位帧无第二层动画）', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, 'A')
      useTabWorkspace.getState().openTab('email', 2, 'B')
      useTabWorkspace.getState().openTab('email', 3, 'C')
    })
    act(() => {
      useTabWorkspace.getState().reorderTab('email:3', 0)
    })
    const tabsEls = screen.getAllByRole('tab')
    expect(tabsEls[0].textContent).toContain('C')
    expect(tabsEls[1].textContent).toContain('A')
    expect(tabsEls[2].textContent).toContain('B')
    expect(container.querySelector('.ttab-closing')).toBeNull()
    expect(container.querySelector('.ttab-enter')).toBeNull()
  })

  test('重排后滑动面坐标跟新 index 走（激活标签 1 → 0 格）', () => {
    const { container } = render(<TabStrip />)
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, 'A')
      useTabWorkspace.getState().openTab('email', 2, 'B') // 激活，index 1
    })
    wireGeometry(container) // tabW = 190（同上组推导）
    expect(surface(container).style.left).toBe('204px') // 12 + 1×(190+2)
    act(() => {
      useTabWorkspace.getState().reorderTab('email:2', 0)
    })
    const surf = surface(container)
    expect(surf.style.left).toBe('12px')
    expect(surf.style.width).toBe('190px')
    // DOM 序同帧跟上 —— 激活的 B 已是第一个对象标签
    expect(screen.getAllByRole('tab')[0].textContent).toContain('B')
  })
})
