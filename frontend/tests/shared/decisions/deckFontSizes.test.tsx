// @vitest-environment happy-dom
//
// 牌堆里所有可能显示中文的文字：中文界面都不落在 text-micro / text-meta（11、12 px 等宽字号只给英文），
// 英文界面保持原型的 text-meta / text-micro。数字和按键字母（kbd）不换。

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest'

import { SharedMotionContext, defaultMotionEnv } from '../../../src/shared/agent-activity'
import { DecisionDeck } from '../../../src/shared/decisions/DecisionDeck'
import type { DecisionCardModel } from '../../../src/shared/decisions/types'
import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { card, flush, makeActions, makeDeck, opt, sendCard } from './deckHarness'

const CJK = /[㐀-䶿一-鿿]/

beforeEach(() => __resetShortcutBus())
afterEach(() => {
  cleanup()
  __resetShortcutBus()
})
afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

const MONO = /^text-(micro|meta)$/

function monoClassOf(el: Element): string | null {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const hit = cur.className
      .toString()
      .split(/\s+/)
      .find((c) => MONO.test(c))
    if (hit) return hit
    if (cur.className.toString().split(/\s+/).includes('text-aux')) return null
  }
  return null
}

/** 自己带中文文字节点的元素 */
function cjkTextElements(root: HTMLElement): Element[] {
  const out: Element[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (CJK.test(n.textContent ?? '') && n.parentElement) out.push(n.parentElement)
  }
  return out
}

function rich(): DecisionCardModel[] {
  return [
    sendCard('s', {
      title: '回复林若溪',
      context: ['对方在等回复'],
      links: [{ label: '周报邮件', href: 'https://example.test', source: 'mail' }],
      stale: undefined
    }),
    card('a', {
      options: [opt('yes', 'commit', { label: '同意' }), opt('no', 'commit', { label: '不同意' })]
    }),
    card('b'),
    card('c'),
    card('d')
  ]
}

async function mountArmed(density: 'full' | 'compact'): Promise<HTMLElement> {
  const { deck } = makeDeck(rich(), makeActions())
  const { container } = render(
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
      <DecisionDeck store={deck} density={density} onOpenLink={() => {}} />
    </SharedMotionContext.Provider>
  )
  const root = container.querySelector<HTMLElement>('[data-deck]')!
  root.focus()
  fireEvent.keyDown(root, { key: 'Enter' })
  await act(async () => {
    await flush()
  })
  return container
}

describe('牌堆字号类', () => {
  test.each(['full', 'compact'] as const)(
    '中文界面（%s）：所有中文文字都不是 text-micro / text-meta',
    async (density) => {
      await i18n.changeLanguage('zh-CN')
      const container = await mountArmed(density)
      const hits = cjkTextElements(container)
      expect(hits.length).toBeGreaterThan(10)
      const bad = hits
        .filter((el) => monoClassOf(el) !== null)
        .map((el) => el.outerHTML.slice(0, 120))
      expect(bad).toEqual([])
    }
  )

  test('英文界面：保持 text-meta / text-micro', async () => {
    await i18n.changeLanguage('en-US')
    const container = await mountArmed('full')
    const header = container.querySelector('[data-slot="0"] header')!
    expect(header.className).toContain('text-micro')
    expect(container.querySelector('[data-slot="0"] h3')!.className).toContain('text-[16px]')
    expect(container.querySelector('[data-slot="0"] input')!.className).toContain('text-meta')
  })
})
