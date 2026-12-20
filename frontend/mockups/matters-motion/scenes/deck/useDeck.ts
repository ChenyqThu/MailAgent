// 把共享的牌堆状态机接到实验台：定时器按当前速度换算，出口是原型的模拟实现（sim.ts），
// 时长取自令牌和场景旋钮。
//
//   const deck = useDeck({ cards: DECK_CARDS })
//   const state = useDeckState(deck)
//   useDeckEvents(deck, (e) => { … })

import { useEffect, useRef, useState } from 'react'

import { createDecisionDeckStore } from '@shared/decisions/store'
import type { DecisionDeckStore, DeckClock } from '@shared/decisions/types'

import { useKnobs, useLabMotion } from '../../lab'
import { toDecisionModel } from './adapter'
import type { DeckCard } from './model'
import { type SimTiming, createSimActions } from './sim'
import { knobs } from './tokens'

export interface UseDeckOptions {
  /** 初始的牌。只在第一次渲染时读取；之后换牌用 deck.reset(cards.map(toDecisionModel)) */
  cards: readonly DeckCard[]
}

/**
 * 创建一个绑定实验台速度的牌堆状态机，组件生命周期内引用稳定。
 * 卸载时不调用 dispose：它会让状态机永久停用，StrictMode 开发模式下的重挂会把牌堆弄成不响应。
 */
export function useDeck({ cards }: UseDeckOptions): DecisionDeckStore {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const msRef = useRef(m.ms)
  msRef.current = m.ms
  const simRef = useRef<SimTiming>({ undoMs: 0, rejudgeMs: 0, batchGapMs: 0 })
  simRef.current = {
    undoMs: m.tokens.undo.duration,
    rejudgeMs: k.rejudgeMs,
    batchGapMs: k.batchGap
  }

  const [store] = useState(() => {
    const clock: DeckClock = {
      after(rawMs, fn) {
        const id = window.setTimeout(fn, msRef.current(rawMs))
        return () => window.clearTimeout(id)
      }
    }
    return createDecisionDeckStore({
      cards: cards.map(toDecisionModel),
      actions: createSimActions(clock, () => simRef.current),
      clock,
      timing: { answerDelayMs: 0 }
    })
  })

  useEffect(() => {
    store.setTiming({ answerDelayMs: 0, armMs: k.armTimeout, lingerMs: k.settledLinger })
  }, [store, k.armTimeout, k.settledLinger])

  return store
}
