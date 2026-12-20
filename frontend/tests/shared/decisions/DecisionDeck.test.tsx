// @vitest-environment happy-dom
//
// 牌堆界面的安全线：键盘只给认领的那一副、不可作答的卡没有作答入口、批准类只「打开」、
// 对外动作先待确认再确认、来源文字一律纯文本、来源链接是不带 href 的按钮、撤销条只显示对外动作。
// 出口是 vi.fn，时钟是假时钟；动画不等待（环境按减少动效渲染）。

import type { TFunction } from 'i18next'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import { toDecisionCard } from '../../../src/shared/decisions/toDecisionCard'
import type {
  DecisionActions,
  DecisionCardModel,
  DecisionDeckProps,
  DecisionDeckStore
} from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import {
  batchCard,
  card,
  deferred,
  exitCalls,
  flush,
  makeActions,
  makeDeck,
  opt,
  sendCard,
  type FakeClock
} from './deckHarness'
import { approveGoneDto, approveRunDto, approveUnknownDto } from './fixtures'

let t: TFunction

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  t = i18n.t.bind(i18n) as TFunction
})

beforeEach(() => {
  __resetShortcutBus()
})

afterEach(() => {
  cleanup()
  __resetShortcutBus()
})

interface Mounted {
  deck: DecisionDeckStore
  clock: FakeClock
  container: HTMLElement
  root: HTMLElement
}

function mount(
  cards: readonly DecisionCardModel[],
  actions: DecisionActions,
  props: Partial<DecisionDeckProps> = {},
  reduced = true
): Mounted {
  const { deck, clock } = makeDeck(cards, actions)
  const { container } = render(
    <SharedMotionContext.Provider value={defaultMotionEnv(reduced)}>
      <DecisionDeck store={deck} {...props} />
    </SharedMotionContext.Provider>
  )
  return { deck, clock, container, root: container.querySelector<HTMLElement>('[data-deck]')! }
}

const front = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('[data-slot="0"]')!

const optionBtn = (scope: HTMLElement, id: string): HTMLButtonElement | null =>
  scope.querySelector<HTMLButtonElement>(`button[data-option="${id}"]`)

const primaryBtn = (container: HTMLElement): HTMLButtonElement =>
  front(container).querySelector<HTMLButtonElement>('button.dk-cta')!

function press(target: Element, key: string, init: KeyboardEventInit = {}): void {
  fireEvent.keyDown(target, { key, ...init })
}

const tick = (clock: FakeClock, ms: number): void => {
  act(() => clock.advance(ms))
}

async function settleExits(): Promise<void> {
  await act(async () => {
    await flush()
  })
}

function queueIds(deck: DecisionDeckStore): string[] {
  return deck.getState().queue.map((e) => e.card.id)
}

describe('键盘：同屏只有认领的一副响应', () => {
  test('两副牌：只有最晚认领的响应；焦点在另一副里按键不响应', () => {
    const a = makeDeck([card('a1'), card('a2')], makeActions())
    const b = makeDeck([card('b1'), card('b2')], makeActions())
    const { container } = render(
      <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
        <DecisionDeck store={a.deck} />
        <DecisionDeck store={b.deck} />
      </SharedMotionContext.Provider>
    )
    const [rootA, rootB] = [...container.querySelectorAll<HTMLElement>('[data-deck]')]
    expect(rootB.getAttribute('data-keyboard')).toBe('claimed')
    expect(rootA.getAttribute('data-keyboard')).toBeNull()

    rootA.focus()
    press(rootA, 'j')
    expect(queueIds(a.deck)).toEqual(['a1', 'a2'])
    expect(queueIds(b.deck)).toEqual(['b1', 'b2'])

    rootB.focus()
    press(rootB, 'j')
    expect(queueIds(b.deck)).toEqual(['b2', 'b1'])
    expect(queueIds(a.deck)).toEqual(['a1', 'a2'])
  })

  test('keyboard 为假的牌不响应；释放后回到前一副', () => {
    const a = makeDeck([card('a1'), card('a2')], makeActions())
    const b = makeDeck([card('b1'), card('b2')], makeActions())
    const tree = (keyboardB: boolean): React.ReactElement => (
      <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
        <DecisionDeck store={a.deck} />
        <DecisionDeck store={b.deck} keyboard={keyboardB} />
      </SharedMotionContext.Provider>
    )
    const { container, rerender } = render(tree(false))
    const [rootA, rootB] = [...container.querySelectorAll<HTMLElement>('[data-deck]')]
    rootB.focus()
    press(rootB, 'j')
    expect(queueIds(b.deck)).toEqual(['b1', 'b2'])

    rootA.focus()
    press(rootA, 'j')
    expect(queueIds(a.deck)).toEqual(['a2', 'a1'])

    rerender(tree(true))
    rootA.focus()
    press(rootA, 'j')
    expect(queueIds(a.deck)).toEqual(['a2', 'a1'])
  })

  test('焦点在 keyboardRoot 之外时不响应', () => {
    const { deck, container } = mount([card('a'), card('b')], makeActions())
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    try {
      outside.focus()
      press(outside, 'j')
      expect(queueIds(deck)).toEqual(['a', 'b'])
      front(container).querySelector<HTMLElement>('button')!.focus()
      press(document.activeElement!, 'j')
      expect(queueIds(deck)).toEqual(['b', 'a'])
    } finally {
      outside.remove()
    }
  })

  test('按住不放的自动重复一律忽略，包括 Enter、数字、S、Z', () => {
    const actions = makeActions()
    const { deck, root } = mount([card('a'), card('b')], actions)
    root.focus()
    for (const key of ['j', 'k', 'Enter', '1', 's', 'z', 'e', 'Escape']) {
      press(root, key, { repeat: true })
    }
    expect(queueIds(deck)).toEqual(['a', 'b'])
    expect(deck.getState().handled).toBe(0)
    expect(exitCalls(actions)).toBe(0)
    press(root, 'j')
    expect(queueIds(deck)).toEqual(['b', 'a'])
  })

  test('焦点在牌堆里时，重复的方向键和 Tab 不会被拦掉', () => {
    const { container } = mount([sendCard('s')], makeActions())
    const btn = primaryBtn(container)
    btn.focus()
    for (const key of ['ArrowDown', 'PageDown', ' ', 'Tab']) {
      const evt = new KeyboardEvent('keydown', {
        key,
        repeat: true,
        bubbles: true,
        cancelable: true
      })
      btn.dispatchEvent(evt)
      expect(evt.defaultPrevented).toBe(false)
    }
  })

  test('焦点在按钮上按住 Enter 不会反复点击', () => {
    const { deck, container } = mount([sendCard('s')], makeActions())
    const btn = primaryBtn(container)
    btn.focus()
    const evt = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat: true,
      bubbles: true,
      cancelable: true
    })
    btn.dispatchEvent(evt)
    expect(evt.defaultPrevented).toBe(true)
    expect(deck.getState().armed).toBeNull()
  })

  test('没拿到键盘的牌堆：焦点在按钮上按住 Enter 同样不会反复点击', () => {
    const { container } = mount([sendCard('s')], makeActions(), { keyboard: false })
    const btn = primaryBtn(container)
    btn.focus()
    const evt = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat: true,
      bubbles: true,
      cancelable: true
    })
    btn.dispatchEvent(evt)
    expect(evt.defaultPrevented).toBe(true)
  })
})

describe('键盘：牌堆处理了的按键不再落进输入框', () => {
  // jsdom 不会往输入框里插字符，所以看浏览器默认动作有没有被拦
  function keyDown(target: Element, key: string): KeyboardEvent {
    const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => {
      target.dispatchEvent(evt)
    })
    return evt
  }

  const keys = ['j', 'k', '1', 'Enter', 'e', 's', 'z', 'Escape']

  describe.each(['full', 'compact'] as const)('%s 密度', (density) => {
    test.each(keys)('焦点在牌堆根上按 %s：拦下默认动作', (key) => {
      const { root } = mount([card('a'), card('b')], makeActions(), { density })
      root.focus()
      expect(keyDown(root, key).defaultPrevented).toBe(true)
    })
  })

  test('草稿卡按 E 进入改草稿，这次按键被拦下；草稿框下提示写明改动保留', () => {
    const { root, deck, container } = mount([sendCard('s')], makeActions())
    root.focus()
    expect(keyDown(root, 'e').defaultPrevented).toBe(true)
    expect(deck.getState().editing).toMatchObject({ key: 's#1', mode: 'draft' })
    expect(container.querySelector('[data-draft-hint]')!.textContent).toContain(
      '退出编辑，改动保留'
    )
  })

  test('草稿卡按「编辑后发送」的数字键：进入改草稿，这次按键被拦下', () => {
    const { root, deck, container } = mount([sendCard('s')], makeActions())
    const digit = optionBtn(front(container), 'edit-send')!.querySelector('kbd')!.textContent!
    root.focus()
    expect(keyDown(root, digit).defaultPrevented).toBe(true)
    expect(deck.getState().editing).toMatchObject({ key: 's#1', mode: 'draft' })
  })

  test('焦点在选项按钮上按 Enter：牌堆不拦，留给按钮自己', () => {
    const { container, deck } = mount([card('a'), card('b')], makeActions())
    const btn = optionBtn(front(container), 'no')!
    btn.focus()
    expect(keyDown(btn, 'Enter').defaultPrevented).toBe(false)
    expect(deck.getState().handled).toBe(0)
  })

  test('没拿到键盘的牌堆：这些键都不拦', () => {
    const { root } = mount([sendCard('s')], makeActions(), { keyboard: false })
    root.focus()
    for (const key of keys) {
      expect(keyDown(root, key).defaultPrevented).toBe(false)
    }
  })
})

describe('向右拖和页脚的提示按主选项的作用写', () => {
  const dragNote = (container: HTMLElement): string =>
    container
      .querySelector('[data-drag-label="right"] [data-drag-note]')!
      .getAttribute('data-drag-note')!
  const footerText = (container: HTMLElement): string =>
    container.querySelector('[data-deck-footer]')!.textContent!

  test('批准卡：主选项是「打开」，拖动提示和页脚都不写作答、撤销', () => {
    const { container } = mount([toDecisionCard(approveRunDto, t)], makeActions())
    expect(dragNote(container)).toBe('松手即打开，不会作答')
    expect(footerText(container)).toContain('向右打开')
    for (const text of [dragNote(container), footerText(container)]) {
      expect(text).not.toContain('作答，')
      expect(text).not.toContain('撤销')
    }
    expect(footerText(container)).not.toContain('向右作答')
  })

  test('重试：拖动提示写重新获取，页脚写重试', () => {
    const card = toDecisionCard(approveUnknownDto, t)
    const actions = makeActions()
    const { container } = mount(
      [{ ...card, recommendedId: 'retry', answerable: 'unknown' }],
      actions
    )
    expect(dragNote(container)).toBe('松手后重新获取这张卡')
    expect(footerText(container)).toContain('向右重试')
  })

  test('没有主选项的卡：页脚只写向左，没有「向右」；也没有向右的标签', () => {
    const { container } = mount([toDecisionCard(approveGoneDto, t)], makeActions())
    expect(container.querySelector('[data-drag-label="right"]')).toBeNull()
    expect(footerText(container)).toContain('向左放一边')
    expect(footerText(container)).not.toContain('向右')
  })

  test('普通作答和对外动作的提示不变', () => {
    const answer = mount([card('a')], makeActions())
    expect(dragNote(answer.container)).toContain('松手即作答')
    expect(footerText(answer.container)).toContain('向右作答')
    cleanup()
    const send = mount([sendCard('s')], makeActions())
    expect(dragNote(send.container)).toBe('对外动作，松手只进入待确认')
    expect(footerText(send.container)).toContain('向右进入待确认')
  })
})

describe('不可作答的卡（S4）', () => {
  test('no：只有「打开」和「放一边」，没有作答类按钮、自由输入、改一下、先问个问题', () => {
    const gone = toDecisionCard(approveGoneDto, t)
    expect(gone.answerable).toBe('no')
    const { container } = mount([gone], makeActions())
    const face = front(container)
    const ids = [...face.querySelectorAll('button[data-option]')].map((b) =>
      b.getAttribute('data-option')
    )
    expect(ids.sort()).toEqual(['later', 'open'])
    expect(face.querySelector('input')).toBeNull()
    expect(face.querySelector('textarea')).toBeNull()
    expect(within(face).queryByText('改一下')).toBeNull()
    expect(within(face).queryByText('先问个问题')).toBeNull()
    expect(face.querySelector('button.dk-cta')).toBeNull()
  })

  test('unknown：只有「重试」「打开」和「放一边」，没有批准按钮', () => {
    const unknown = toDecisionCard(approveUnknownDto, t)
    expect(unknown.answerable).toBe('unknown')
    const { container } = mount([unknown], makeActions())
    const face = front(container)
    const ids = [...face.querySelectorAll('button[data-option]')].map((b) =>
      b.getAttribute('data-option')
    )
    expect(ids.sort()).toEqual(['later', 'open', 'retry'])
    expect(face.querySelector('input')).toBeNull()
    expect(within(face).queryByText('改一下')).toBeNull()
    expect(within(face).queryByText('先问个问题')).toBeNull()
    expect(face.querySelector('button.dk-cta')).toBeNull()
    expect(optionBtn(face, 'retry')).not.toBeNull()
    expect(optionBtn(face, 'open')).not.toBeNull()
  })

  test('卡片自己带了作答选项也不显示：只剩 open、retry 和放一边，Enter 与数字键不碰出口', () => {
    const actions = makeActions()
    const sneaky = card('x', {
      answerable: 'no',
      answerableReason: 'approval_gone',
      recommendedId: 'yes',
      options: [
        opt('yes', 'commit'),
        opt('send', 'outbound'),
        opt('open', 'open'),
        opt('retry', 'retry')
      ]
    })
    const { container, root, deck } = mount([sneaky], actions)
    const face = front(container)
    const ids = [...face.querySelectorAll('button[data-option]')].map((b) =>
      b.getAttribute('data-option')
    )
    expect(ids.sort()).toEqual(['later', 'open', 'retry'])
    expect(face.querySelector('button.dk-cta')).toBeNull()
    root.focus()
    press(root, 'Enter')
    press(root, '1')
    press(root, '2')
    expect(exitCalls(actions)).toBe(0)
    expect(deck.getState().handled).toBe(0)
  })

  test('不可作答的卡按 Enter 或数字键不会碰出口；打开和重试只交给调用方', () => {
    const actions = makeActions()
    const onOpen = vi.fn()
    const onRetry = vi.fn()
    const unknown = toDecisionCard(approveUnknownDto, t)
    const { container, root } = mount([unknown], actions, { onOpen, onRetry })
    root.focus()
    press(root, 'Enter')
    expect(onOpen).not.toHaveBeenCalled()

    fireEvent.click(optionBtn(front(container), 'retry')!)
    expect(onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(optionBtn(front(container), 'open')!)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen.mock.calls[0]![0]).toMatchObject({ id: unknown.id })
    expect(exitCalls(actions)).toBe(0)
  })
})

describe('批准类卡片只「打开」', () => {
  test('可作答的批准卡：点主按钮和按 Enter 都只触发 onOpen，不调用任何出口', async () => {
    const actions = makeActions()
    const onOpen = vi.fn()
    const approve = toDecisionCard(approveRunDto, t)
    expect(approve.answerable).toBe('yes')
    const { container, root, deck } = mount([approve], actions, { onOpen })

    const primary = primaryBtn(container)
    expect(primary.getAttribute('data-option')).toBe('open')
    fireEvent.click(primary)
    expect(onOpen).toHaveBeenCalledTimes(1)

    root.focus()
    press(root, 'Enter')
    expect(onOpen).toHaveBeenCalledTimes(2)
    expect(onOpen.mock.calls[1]![0]).toMatchObject({ id: approve.id })

    await settleExits()
    expect(exitCalls(actions)).toBe(0)
    expect(deck.getState().handled).toBe(0)
    expect(deck.getState().queue).toHaveLength(1)
  })
})

describe('对外动作：先待确认，再确认', () => {
  test('点击：第一次只进入待确认（主按钮换字、不调出口）；紧接着再点仍不发；过了 400 ms 才发，且只发一次', async () => {
    const actions = makeActions()
    const { container, clock, deck } = mount([sendCard('s')], actions)
    const primary = primaryBtn(container)
    expect(primary.textContent).toContain('send')

    fireEvent.click(primary)
    expect(deck.getState().armed).toMatchObject({ optionId: 'send' })
    await waitFor(() => expect(primary.textContent).toContain('确认发送'))
    expect(front(container).querySelector('[data-card]')!.getAttribute('data-armed')).toBe('true')
    expect(actions.confirmOutbound).not.toHaveBeenCalled()

    fireEvent.click(primary)
    await settleExits()
    expect(actions.confirmOutbound).not.toHaveBeenCalled()
    expect(deck.getState().armed).not.toBeNull()

    tick(clock, 400)
    fireEvent.click(primaryBtn(container))
    await settleExits()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
    expect(exitCalls(actions)).toBe(1)
  })

  test('键盘：Enter 同样先待确认；紧接着的 Enter 不发；400 ms 后的 Enter 才发', async () => {
    const actions = makeActions()
    const { root, clock, deck, container } = mount([sendCard('s')], actions)
    root.focus()
    press(root, 'Enter')
    expect(deck.getState().armed).toMatchObject({ optionId: 'send' })
    await waitFor(() => expect(primaryBtn(container).textContent).toContain('确认发送'))
    expect(actions.confirmOutbound).not.toHaveBeenCalled()

    press(root, 'Enter')
    await settleExits()
    expect(actions.confirmOutbound).not.toHaveBeenCalled()

    tick(clock, 400)
    press(root, 'Enter')
    await settleExits()
    expect(actions.confirmOutbound).toHaveBeenCalledTimes(1)
  })

  test('Esc 退回待确认，什么都没有发出', async () => {
    const actions = makeActions()
    const { root, deck } = mount([sendCard('s')], actions)
    root.focus()
    press(root, 'Enter')
    press(root, 'Escape')
    expect(deck.getState().armed).toBeNull()
    await settleExits()
    expect(exitCalls(actions)).toBe(0)
  })

  test('批量卡：确认按钮写明封数', async () => {
    const { container, root } = mount([batchCard('b')], makeActions())
    root.focus()
    press(root, 'Enter')
    await waitFor(() => expect(primaryBtn(container).textContent).toContain('确认发送 3 封'))
    expect(container.querySelector('[data-arm-line]')?.textContent).toContain(
      '逐封发给 方语桐、乔子默、叶知秋 · 邮件 · 3 封'
    )
  })
})

describe('不可信文字按纯文本渲染', () => {
  const evil = '<b>x</b>'

  test('标题、背景、选项文字、草稿正文和收件人、来源行、来源链接：找得到字面文字，DOM 里没有 b 元素', () => {
    const c = sendCard('s', {
      title: evil,
      context: [evil],
      source: { matterTitle: evil, via: evil, sinceMs: Date.now() },
      links: [{ label: evil, href: 'https://example.test/x', source: 'mail' }],
      options: [
        opt('send', 'outbound', { label: evil }),
        opt('edit-send', 'edit-send'),
        opt('no', 'commit', { label: evil })
      ],
      drafts: [{ id: 'd1', channel: 'email', to: [evil], body: evil, subject: evil }]
    })
    const { container } = mount([c], makeActions(), { onOpenLink: vi.fn() })
    expect(container.querySelector('b')).toBeNull()
    const face = front(container)
    expect(within(face).getAllByText(evil, { exact: false }).length).toBeGreaterThan(5)
    expect(screen.getAllByText(evil, { exact: true }).length).toBeGreaterThan(0)
  })

  test('作答后的通知里也是字面文字', async () => {
    const c = card('a', { options: [opt('yes', 'commit', { label: evil })], recommendedId: 'yes' })
    const { container, root } = mount([c, card('z')], makeActions())
    root.focus()
    press(root, 'Enter')
    await waitFor(() => expect(container.querySelector('[data-deck-notice]')).not.toBeNull())
    expect(container.querySelector('[data-deck-notice]')!.textContent).toBe(
      `已选「${evil}」 · Z 撤销`
    )
    expect(container.querySelector('b')).toBeNull()
  })

  test('改过的草稿和自由输入的内容也不解释标记', () => {
    const { container, root, deck } = mount([sendCard('s')], makeActions())
    root.focus()
    press(root, 'e')
    const area = front(container).querySelector('textarea')!
    fireEvent.change(area, { target: { value: evil } })
    expect(deck.getState().draftEdits['s#1/s-d1']).toBe(evil)
    deck.escape()
    expect(container.querySelector('b')).toBeNull()
    expect(within(front(container)).getByText(evil)).not.toBeNull()
  })
})

describe('来源链接', () => {
  const linked = (): DecisionCardModel =>
    card('a', {
      links: [
        { label: '周报邮件', href: 'https://example.test/mail/1', source: 'mail' },
        { label: '评审纪要', href: 'https://example.test/doc/2', source: 'notion' }
      ]
    })

  test('是按钮、不带 href；提供 onOpenLink 时点击交出（卡片，链接）', () => {
    const onOpenLink = vi.fn()
    const c = linked()
    const { container } = mount([c], makeActions(), { onOpenLink })
    const links = [...container.querySelectorAll<HTMLButtonElement>('[data-source-link]')]
    expect(links.length).toBeGreaterThanOrEqual(2)
    for (const link of links) {
      expect(link.tagName).toBe('BUTTON')
      expect(link.getAttribute('type')).toBe('button')
      expect(link.hasAttribute('href')).toBe(false)
      expect(link.disabled).toBe(false)
    }
    expect(container.querySelector('a')).toBeNull()
    fireEvent.click(links[0]!)
    expect(onOpenLink).toHaveBeenCalledTimes(1)
    expect(onOpenLink.mock.calls[0]![0]).toMatchObject({ id: 'a' })
    expect(onOpenLink.mock.calls[0]![1]).toMatchObject({ href: 'https://example.test/mail/1' })
  })

  test('没提供 onOpenLink 时只显示、不可点', () => {
    const { container } = mount([linked()], makeActions())
    const links = [...container.querySelectorAll<HTMLButtonElement>('[data-source-link]')]
    expect(links.length).toBeGreaterThanOrEqual(2)
    for (const link of links) {
      expect(link.disabled).toBe(true)
      expect(link.hasAttribute('href')).toBe(false)
    }
    expect(container.querySelector('a')).toBeNull()
  })
})

describe('撤销条：只显示对外动作', () => {
  test('普通作答的撤销窗口不进撤销条；对外动作进撤销条，有「撤销」', async () => {
    const actions = makeActions()
    const plain = makeDeck([card('a'), card('z')], actions, { answerDelayMs: 5000 })
    const { container } = render(
      <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
        <DecisionDeck store={plain.deck} />
      </SharedMotionContext.Provider>
    )
    act(() => plain.deck.choose('yes'))
    expect(plain.deck.getState().pending).toHaveLength(1)
    expect(container.querySelector('[data-pending]')).toBeNull()
    cleanup()

    const { container: c2, root, clock } = mount([sendCard('s')], makeActions())
    root.focus()
    press(root, 'Enter')
    tick(clock, 400)
    press(root, 'Enter')
    await settleExits()
    const bar = c2.querySelector<HTMLElement>('[data-undo-tray] [data-pending]')
    expect(bar).not.toBeNull()
    expect(bar!.getAttribute('data-phase')).toBe('window')
    expect(within(bar!).getByText('撤销')).not.toBeNull()
    expect(bar!.textContent).toContain('已排队')
  })

  test('「停止其余」只在逐封发送中且有 stopRest 出口时出现；点它调用 stopRest', async () => {
    const run = async (
      omit: readonly (keyof DecisionActions)[]
    ): Promise<Mounted & { actions: ReturnType<typeof makeActions> }> => {
      const actions = makeActions(omit)
      const gate = deferred<{ status: 'ok' }>()
      actions.confirmOutbound.mockImplementation(async (_card, _choice, report) => {
        report({ type: 'sending', draftId: 'd-fang', index: 1, total: 3 })
        return gate.promise
      })
      const m = mount([batchCard('b')], actions)
      m.root.focus()
      press(m.root, 'Enter')
      tick(m.clock, 400)
      press(m.root, 'Enter')
      await settleExits()
      return { ...m, actions }
    }

    const withStop = await run([])
    const bar = withStop.container.querySelector<HTMLElement>('[data-pending]')!
    expect(bar.getAttribute('data-phase')).toBe('sending')
    const stop = within(bar).getByText('停止其余')
    fireEvent.click(stop)
    await settleExits()
    expect(withStop.actions.stopRest).toHaveBeenCalledTimes(1)
    cleanup()
    __resetShortcutBus()

    const withoutStop = await run(['stopRest'])
    const bar2 = withoutStop.container.querySelector<HTMLElement>('[data-pending]')!
    expect(bar2.getAttribute('data-phase')).toBe('sending')
    expect(within(bar2).queryByText('停止其余')).toBeNull()
  })

  test('排队窗口里点「撤销」：什么都没有发出，卡片回到牌堆', async () => {
    const actions = makeActions()
    const { container, root, clock, deck } = mount([sendCard('s')], actions)
    root.focus()
    press(root, 'Enter')
    tick(clock, 400)
    press(root, 'Enter')
    await settleExits()
    const bar = container.querySelector<HTMLElement>('[data-pending]')!
    fireEvent.click(within(bar).getByText('撤销'))
    await settleExits()
    expect(queueIds(deck)).toEqual(['s'])
    expect(deck.getState().notice?.code).toBe('undone')
  })
})

describe('通知显示在牌堆顶部', () => {
  test('待确认：顶部写出「待确认：……还没有发出」', async () => {
    const { container, root } = mount([sendCard('s')], makeActions())
    root.focus()
    press(root, 'Enter')
    await waitFor(() =>
      expect(container.querySelector('[data-deck-notice="armed"]')?.textContent).toBe(
        '待确认：发给林若溪的邮件还没有发出'
      )
    )
  })
})

describe('减少动效与完整动效都能渲染', () => {
  test.each([true, false])('reduced=%s：待确认状态和撤销条可见', async (reduced) => {
    const actions = makeActions()
    const { container, root, clock } = mount([sendCard('s')], actions, {}, reduced)
    root.focus()
    press(root, 'Enter')
    await waitFor(() => expect(primaryBtn(container).textContent).toContain('确认发送'))
    expect(front(container).querySelector('[data-card]')!.getAttribute('data-armed')).toBe('true')
    tick(clock, 400)
    press(root, 'Enter')
    await settleExits()
    const bar = container.querySelector('[data-pending]')
    expect(bar).not.toBeNull()
    // 倒计时条是一次性 CSS 动画：只在完整动效下出现，减少动效保留数字倒计时
    expect(container.querySelector('.dk-undo-bar') !== null).toBe(!reduced)
    expect(bar!.textContent).toMatch(/5 秒后发送/)
  })

  test('空牌堆：没有事情在等', () => {
    const { container } = mount([], makeActions())
    expect(container.querySelector('[data-deck-empty]')?.textContent).toContain('没有事情在等')
  })
})

describe('版面与出口能力', () => {
  test('没有 ask、没有 confirmOutbound 的出口：对应的入口和选项不显示', () => {
    const actions = makeActions(['ask', 'confirmOutbound'])
    const { container } = mount([sendCard('s')], actions)
    const face = front(container)
    expect(within(face).queryByText('先问个问题')).toBeNull()
    expect(optionBtn(face, 'send')).toBeNull()
    expect(optionBtn(face, 'no')).not.toBeNull()
  })

  test('同一张卡里多个选项：数字键对应的按钮显示数字提示', () => {
    const { container } = mount([card('a')], makeActions())
    const no = optionBtn(front(container), 'no')!
    expect(no.querySelector('kbd')?.textContent).toBe('2')
    expect(front(container).querySelector('button.dk-cta kbd')).not.toBeNull()
  })

  test('紧凑密度可以渲染，且没有自由输入', () => {
    const { container } = mount([sendCard('s')], makeActions(), { density: 'compact' })
    expect(front(container).querySelector('input')).toBeNull()
    expect(container.querySelector('[data-deck-header]')).not.toBeNull()
  })
})
