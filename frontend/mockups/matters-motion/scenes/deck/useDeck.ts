// 把牌堆状态机接到实验台：定时器按当前速度换算，时长取自令牌和场景旋钮。
//
//   const deck = useDeck({ cards: DECK_CARDS })
//   const state = useDeckState(deck)
//   useDeckEvents(deck, (e) => { … })

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { useKnobs, useLabMotion } from '../../lab'
import type { DeckCard } from './model'
import {
  type DeckClock,
  type DeckEvent,
  type DeckState,
  type DeckStore,
  type DeckTiming,
  createDeckStore
} from './store'
import { knobs } from './tokens'

export interface UseDeckOptions {
  /** 初始的牌。只在第一次渲染时读取；之后换牌用 deck.reset(cards) */
  cards: readonly DeckCard[]
  /** 覆盖时长参数（缺省取 undo 令牌和本场景旋钮） */
  timing?: Partial<DeckTiming>
}

/** 创建一个绑定实验台速度的牌堆状态机，组件生命周期内引用稳定。 */
export function useDeck({ cards, timing }: UseDeckOptions): DeckStore {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const msRef = useRef(m.ms)
  msRef.current = m.ms

  const [store] = useState(() => {
    const clock: DeckClock = {
      after(rawMs, fn) {
        const id = window.setTimeout(fn, msRef.current(rawMs))
        return () => window.clearTimeout(id)
      }
    }
    return createDeckStore({ cards, clock })
  })

  const undoMs = m.tokens.undo.duration
  useEffect(() => {
    store.setTiming({
      undoMs,
      armMs: k.armTimeout,
      rejudgeMs: k.rejudgeMs,
      batchGapMs: k.batchGap,
      lingerMs: k.settledLinger,
      ...timing
    })
  }, [store, undoMs, k.armTimeout, k.rejudgeMs, k.batchGap, k.settledLinger, timing])

  useEffect(() => () => store.dispose(), [store])
  return store
}

/** 订阅牌堆状态 */
export function useDeckState(store: DeckStore): DeckState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}

/** 订阅牌堆事件（作答、排队、发送、撤销……）。handler 不需要稳定引用。 */
export function useDeckEvents(store: DeckStore, handler: (e: DeckEvent) => void): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => store.on((e) => ref.current(e)), [store])
}
