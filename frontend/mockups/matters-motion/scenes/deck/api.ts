// 牌堆对外的接口。「今天」工作台、托盘弹窗、自动演示从这里引入：
//   import { DecisionDeck, useDeck, DECK_CARDS } from '../deck/api'
// 状态（store.ts）和界面（DecisionDeck 等）分开：外部可以注入卡片、追加新卡、
// 触发与真人操作完全相同的动作、监听事件。

// 状态机
export { createDeckStore, draftsOf, picksOf, DEFAULT_TIMING } from './store'
export type {
  ActOpts,
  CreateDeckOptions,
  DeckClock,
  DeckEvent,
  DeckNotice,
  DeckState,
  DeckStore,
  DeckTiming,
  EditMode,
  HistoryItem,
  PendingPhase,
  PendingSend
} from './store'

// 接到实验台的 hook
export { useDeck, useDeckEvents, useDeckState } from './useDeck'
export type { UseDeckOptions } from './useDeck'

// 界面
export { DecisionDeck, DeckHeader, deckHeadline, handleDeckKey } from './DecisionDeck'
export type { DecisionDeckProps, DeckHeaderProps } from './DecisionDeck'
export { DecisionCardView } from './DecisionCardView'
export type { CardDensity, DecisionCardViewProps } from './DecisionCardView'
export { UndoBar, UndoTray } from './UndoBar'
export type { UndoBarProps, UndoTrayProps } from './UndoBar'

// 数据与文案
export type {
  DeckCard,
  DeckDirection,
  DeckEntry,
  DeckVia,
  DragRelease,
  OptionRole,
  RejudgeOutcome
} from './model'
export { confirmLabel, describeDrafts, optionRole, orderedOptions, recipientLine } from './model'
export { ARRIVALS, DECK_CARDS, makeStale, remainderCard, toDeckCard } from './data'
export { knobs as deckKnobs } from './tokens'
