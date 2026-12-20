// 牌堆对原型其他场景的出入口。「今天」工作台、环境表面、减少动效对照从这里引入：
//   import { DecisionDeck, useDeck, DECK_CARDS } from '../deck/api'
// 状态机和界面都是共享层的（@shared/decisions）；这里另外放原型自己的东西：
// 卡片数据、转成视图模型的适配函数、模拟出口、接实验台的 useDeck。

// 共享层
export { DecisionDeck, UndoTray } from '@shared/decisions'
export { createDecisionDeckStore } from '@shared/decisions/store'
export { deckHeadline, describeDraftList, noticeText, useTextCtx } from '@shared/decisions/deckText'
export type { TextCtx } from '@shared/decisions/deckText'
export { draftsOf } from '@shared/decisions/selectors'
export { useDeckEvents, useDeckState } from '@shared/decisions/useDeckStore'
export type {
  DecisionCardModel,
  DecisionDeckStore,
  DeckClock,
  DeckDensity,
  DeckEntry,
  DeckEvent,
  DeckState,
  DeckTiming
} from '@shared/decisions/types'

// 原型
export { useDeck } from './useDeck'
export type { UseDeckOptions } from './useDeck'
export { sourceOf, toDecisionModel } from './adapter'
export { createSimActions } from './sim'
export type { SimTiming } from './sim'
export type { DeckCard, RejudgeOutcome } from './model'
export { ARRIVALS, DECK_CARDS, makeStale, remainderCard, toDeckCard } from './data'
export { knobs as deckKnobs } from './tokens'
