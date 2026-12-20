// 订阅牌堆状态机的两个 hook（契约 4.3：每个实例一个手写 store，用 useSyncExternalStore 订阅）。

import { useEffect, useRef, useSyncExternalStore } from 'react'

import type { DecisionDeckStore, DeckEvent, DeckState } from './types'

export function useDeckState(store: DecisionDeckStore): DeckState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}

/** 订阅牌堆事件（作答、排队、发送、撤销……）。handler 不需要稳定引用 */
export function useDeckEvents(store: DecisionDeckStore, handler: (e: DeckEvent) => void): void {
  const ref = useRef(handler)
  useEffect(() => {
    ref.current = handler
  })
  useEffect(() => store.on((e) => ref.current(e)), [store])
}
