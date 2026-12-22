import { useCallback, useSyncExternalStore } from 'react'

import type { ProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import type { DecisionCardModel } from '@shared/decisions/types'

/** 两种卡是助手已经写好、只等过目的；其余要先拿主意。 */
const READY_KINDS: ReadonlySet<DecisionCardModel['kind']> = new Set(['review', 'send'])

export interface DeckCount {
  ready: number
  asks: number
}

/** 牌堆里现在有几张卡。跟着牌堆走：刚答掉的不等服务端返回就少一张。 */
export function useDeckCount({ store, queue }: ProductDeck): DeckCount {
  const subscribe = useCallback(
    (onChange: () => void) => store?.subscribe(onChange) ?? (() => undefined),
    [store]
  )
  const entries = useSyncExternalStore(subscribe, () => store?.getState().queue ?? null)
  const cards = entries === null ? queue.cards : entries.map(({ card }) => card)
  const ready = cards.filter(({ kind }) => READY_KINDS.has(kind)).length
  return { ready, asks: cards.length - ready }
}
