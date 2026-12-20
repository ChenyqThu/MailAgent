// 第 1 行：卡片抛出和升起。真实的牌堆（紧凑密度），触发就是「作答前牌」：
// 正常是抛出加下一张升起，减少动效是 120 ms 淡出淡入。顶部「已处理 · 还剩」的计数两边一样照常更新。
// 抛完一副牌后，过一会儿自动重新发牌，所以一直可以再按。

import { useEffect, useRef } from 'react'

import { useKnobs, useLabSequence } from '../../../lab'
import {
  DECK_CARDS,
  DecisionDeck,
  type DeckCard,
  deckKnobs,
  toDecisionModel,
  useDeck,
  useDeckState
} from '../../deck/api'
import { type Bus, useBusEffect } from '../bus'

/** 全是不对外的卡：一次作答就抛出，不进待确认 */
const CARDS: readonly DeckCard[] = ['dc-missing-data', 'dc-start-quote', 'dc-close-pilot-list', 'dc-approve-browser'].map(
  (id) => DECK_CARDS.find((c) => c.id === id)!
)

export function ThrowDemo({ bus }: { bus: Bus }): React.JSX.Element {
  const deck = useDeck({ cards: CARDS })
  const state = useDeckState(deck)
  const dk = useKnobs(deckKnobs)
  const seq = useLabSequence()
  const seqRef = useRef(seq)
  seqRef.current = seq

  useBusEffect(bus, () => {
    const front = deck.getState().queue[0]
    if (front) deck.primary({ via: 'auto' })
    else deck.reset(CARDS.map(toDecisionModel))
  })

  // 抛完：停一会儿再发一副新牌
  const empty = state.queue.length === 0
  useEffect(() => {
    if (!empty) return
    return seqRef.current.after(2200, () => deck.reset(CARDS.map(toDecisionModel)))
  }, [empty, deck])

  return (
    <DecisionDeck
      store={deck}
      density="compact"
      width={328}
      keyboard={false}
      footer={false}
      tuning={dk}
    />
  )
}
