// 事项页和任务页的「需要我」：把决策卡分到任务行上，管哪一件展开、答完以后去哪一件。
//
// 作答、撤销、放一边、失败和冲突都在牌堆的状态机里（DecisionDeckStore），这里只决定显示在哪。
// 状态机的动作都作用在前牌上，所以展开哪一张就把哪一张提到最前。
//
// 事项页的实例跟着任务列表走（列表按事项编号重建）：换事项时撤销窗口里还没交出的作答由 dispose 立即交给
// 出口，不会被对齐当成「在别处处理」取消。

import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref
} from 'react'
import { useNavigate } from '@tanstack/react-router'

import type { MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import {
  answerUndoText,
  describeDraftList,
  noticeText,
  useTextCtx,
  type TextCtx
} from '@shared/decisions/deckText'
import { answerUndoNotice } from '@shared/decisions/selectors'
import type {
  DecisionCardModel,
  DecisionDeckStore,
  DeckEntry,
  DeckEvent,
  DeckPending,
  DeckState
} from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { MOTION_TOKENS } from '@shared/lib/motion-tokens'
import { toastFailure } from '@shared/lib/toastFailure'

import { openDecisionTarget } from '../decisions/openDecisionTarget'
import { useProductDeck } from '../decisions/useProductDeck'
import { focusTask } from '../detail/taskFocus'
import { decisionHasFocus, focusDecision } from './decisionRegion'
import { decisionItemId, type DecisionRowKey } from './matterDecisionRows'

/** 一行上的决定：还等着作答，或者刚答完、还看得到撤销。 */
export interface RowDecision {
  card: DecisionCardModel
  /** 刚答完的为 null */
  entry: DeckEntry | null
  /** 刚答完时那一句。`run` 为 null 时已经在提交，撤不回了。 */
  answered: { text: string; run: (() => void) | null } | null
}

export interface MatterDecisionsHandle {
  /** 展开这张卡所在的那一行。放一边的取回来；不在待办里时什么都不做。 */
  open(cardId: string, options?: { focus?: boolean }): void
  /** 收起单独成行的那张卡。没有展开的返回 false。 */
  closeCard(): boolean
}

export interface MatterDecisions {
  store: DecisionDeckStore | null
  state: DeckState | null
  /** 按读模型的先后，最急的在前 */
  rows: { key: DecisionRowKey; decision: RowDecision }[]
  /** 卡和派发都读过一次了，`rows` 可信 */
  ready: boolean
  failed: boolean
  retry(): void
  openCardId: string | null
  toggleCard(card: DecisionCardModel): void
  /** 收起正展开的那一行，焦点回到这一行的标题 */
  close(): void
}

const NO_STATE = (): null => null
const NO_SUBSCRIBE = (): (() => void) => () => undefined

function pendingText(ctx: TextCtx, pending: DeckPending): string {
  if (pending.phase === 'committing') return ctx.t('decisions.deck.undo.committing')
  const { option, choice, leftMs } = pending
  if (pending.outbound) {
    const what = describeDraftList(ctx, pending.drafts)
    if (pending.phase === 'sent') return ctx.t('decisions.deck.undo.sent', { what })
    if (leftMs === 0) return `${ctx.t('decisions.deck.undo.delivering')} · ${what}`
    const wait = ctx.t('decisions.deck.undo.secondsSingle', { seconds: Math.ceil(leftMs / 1000) })
    return `${ctx.t('decisions.deck.undo.queued')} · ${wait} · ${what}`
  }
  return answerUndoText(ctx, {
    id: 0,
    tone: 'ok',
    code: option.role === 'later' ? 'set-aside' : 'answered',
    params:
      choice.note !== undefined
        ? { note: choice.note }
        : { label: option.label, optionId: option.id }
  })
}

function rowDecision(
  card: DecisionCardModel,
  state: DeckState,
  store: DecisionDeckStore,
  ctx: TextCtx
): RowDecision | null {
  const entry = state.queue.find((row) => row.card.id === card.id)
  if (entry) return { card: entry.card, entry, answered: null }
  const pending = state.pending.find(
    ({ entry: { card: held }, phase }) =>
      held.id === card.id && (phase === 'window' || phase === 'committing' || phase === 'sent')
  )
  if (pending) {
    // 倒数到零就交给邮件或 Teams 了，撤不回
    const open = pending.phase === 'window' && !(pending.outbound && pending.leftMs === 0)
    const run = open ? () => store.undoPending(pending.id) : null
    return { card, entry: null, answered: { text: pendingText(ctx, pending), run } }
  }
  // 不可作答的卡只在本地放一边，没有撤销窗口，撤销留到下一条通知出现
  const last = state.history.at(-1)
  const notice = answerUndoNotice(state, store.actions)
  if (notice && last?.pendingId === undefined && last?.entry.card.id === card.id) {
    return {
      card,
      entry: null,
      answered: { text: answerUndoText(ctx, notice), run: () => store.undo({ via: 'click' }) }
    }
  }
  return null
}

export function useMatterDecisions({
  matterId,
  items,
  dispatches,
  dispatchesLoading,
  openItemId,
  onOpenItem,
  onOpenReview,
  pane,
  ref
}: {
  /** null 是所有事项 */
  matterId: string | null
  /** 任务列表里画得出来的条目 */
  items: readonly MatterItem[]
  dispatches: readonly MatterItemDispatch[]
  /** 派发还没读到时，提案对不上任务，先不分行 */
  dispatchesLoading: boolean
  openItemId: number | null
  onOpenItem(item: MatterItem | null): void
  /** 「逐项看」：打开这份提案的审阅弹窗 */
  onOpenReview(updateId: number, card: DecisionCardModel): void
  /** 任务页：列表旁边一直开着一条，没有「收起」。单独成行的卡选没选中由页面管。 */
  pane?: { cardId: string | null; onOpenCard(cardId: string): void }
  ref?: Ref<MatterDecisionsHandle>
}): MatterDecisions {
  const navigate = useNavigate()
  const ctx = useTextCtx()
  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const { store, queue, onOpen, onRetry } = useProductDeck(
    matterId === null ? {} : { matter: matterId },
    (card) =>
      openDecisionTarget(card, {
        kind: 'matter',
        navigate: (to) => void navigate({ to }),
        openReview: (updateId) => onOpenReview(updateId, card),
        revealItem: (itemId) => onOpenItem(itemsById.get(itemId) ?? null)
      }),
    'matter'
  )
  const state = useSyncExternalStore(store?.subscribe ?? NO_SUBSCRIBE, store?.getState ?? NO_STATE)
  const [ownCard, setOwnCard] = useState<string | null>(null)
  const cardOpen = pane ? pane.cardId : ownCard
  // 展开了任务，单独成行的那张就收起
  if (openItemId !== null && ownCard !== null) setOwnCard(null)
  const openKey: DecisionRowKey | null = openItemId ?? cardOpen

  // 回信一交出去，读模型里就没有这张卡了，撤回后也要等重取才有；这期间仍画在原来那一行。
  // 值是它原来排第几。
  const [sentFrom, setSentFrom] = useState<ReadonlyMap<string, number>>(new Map())

  const ready = store !== null && !queue.isLoading && !dispatchesLoading
  const rowOf = (card: DecisionCardModel): DecisionRowKey => {
    const itemId = decisionItemId(card, dispatches)
    return itemId !== null && itemsById.has(itemId) ? itemId : card.id
  }
  const rowsOf = (current: DeckState | null): MatterDecisions['rows'] => {
    if (!ready || !current) return []
    const taken = new Set<DecisionRowKey>()
    const cards = [...queue.cards]
    for (const { card } of [...current.queue, ...current.pending.map((row) => row.entry)]) {
      const index = sentFrom.get(card.id)
      if (index !== undefined && !cards.some((row) => row.id === card.id)) {
        cards.splice(index, 0, card)
      }
    }
    return cards.flatMap((card) => {
      const key = rowOf(card)
      // 同一条任务有两张卡时先处理前一张
      if (taken.has(key)) return []
      const decision = rowDecision(card, current, store, ctx)
      if (!decision) return []
      taken.add(key)
      return { key, decision }
    })
  }
  const rows = rowsOf(state)

  const focusRequest = useRef<string | null>(null)
  useEffect(() => {
    if (focusRequest.current !== null && focusDecision(focusRequest.current)) {
      focusRequest.current = null
    }
  })
  const openCard = (card: DecisionCardModel, focus: boolean): void => {
    const key = rowOf(card)
    if (focus) focusRequest.current = card.id
    if (typeof key === 'number') onOpenItem(itemsById.get(key) ?? null)
    else if (pane) pane.onOpenCard(key)
    else {
      if (openItemId !== null) onOpenItem(null)
      setOwnCard(key)
    }
  }
  const closeOpen = (): void => {
    if (pane) return
    if (openItemId !== null) onOpenItem(null)
    setOwnCard(null)
  }

  // 答完以后停在原处，过了撤销时间再去下一件。这期间用户展开了别的，或自己收起了，就不动。
  const leaving = useRef<string | null>(null)
  const asideTimer = useRef<number | undefined>(undefined)
  const advance = (answered: DecisionCardModel): void => {
    leaving.current = null
    const from = rowOf(answered)
    if (!store || openKey !== from) return
    const live = new Set(store.getState().queue.map((entry) => entry.card.id))
    const waiting = queue.cards.filter((card) => live.has(card.id))
    const next = waiting.find((card) => rowOf(card) === from) ?? waiting[0]
    const follow = decisionHasFocus(answered.id)
    if (next) {
      openCard(next, follow)
      return
    }
    closeOpen()
    if (follow) focusTask(from)
  }
  const onEvent = (event: DeckEvent): void => {
    switch (event.type) {
      case 'press':
        if (event.option.role === 'open') onOpen(event.entry.card)
        else if (event.option.role === 'retry') onRetry()
        return
      case 'answer': {
        const { card } = event.entry
        // 按下的按钮马上就没了，焦点留在这一块里，Z 才能撤销
        if (decisionHasFocus(card.id)) focusDecision(card.id)
        leaving.current = card.id
        window.clearTimeout(asideTimer.current)
        if (!store?.getState().pending.some((row) => row.entry.card.id === card.id)) {
          asideTimer.current = window.setTimeout(() => {
            if (leaving.current === card.id) handlers.current.advance(card)
          }, MOTION_TOKENS.undo.duration)
        }
        return
      }
      case 'queue': {
        const { card } = event.entry
        if (decisionHasFocus(card.id)) focusDecision(card.id)
        leaving.current = card.id
        const index = queue.cards.findIndex((row) => row.id === card.id)
        if (index >= 0) setSentFrom((current) => new Map(current).set(card.id, index))
        return
      }
      case 'settled': {
        const { outbound, phase, totalMs, entry } = event.pending
        if (!outbound || leaving.current !== entry.card.id) return
        window.clearTimeout(asideTimer.current)
        if (phase !== 'window') {
          leaving.current = null
          return
        }
        asideTimer.current = window.setTimeout(() => {
          if (leaving.current === entry.card.id) handlers.current.advance(entry.card)
        }, totalMs)
        return
      }
      case 'commit':
        if (event.pending.outbound) return
        if (leaving.current === event.pending.entry.card.id) advance(event.pending.entry.card)
        return
      case 'undo':
        leaving.current = null
        openCard(event.entry.card, true)
        return
      case 'cycle':
        openCard(event.to.card, true)
    }
  }
  const openById = (cardId: string, focus: boolean): void => {
    const card = queue.cards.find((row) => row.id === cardId)
    if (card) openCard(card, focus)
  }

  // 打开事项时展开最急的那一件；从别处点名来的，展开点名的那一件。只在第一次读到时做。
  const started = useRef(false)
  const requested = useRef<{ cardId: string; focus: boolean } | null>(null)
  const start = (): void => {
    started.current = true
    const wanted = requested.current
    // 牌堆刚在同一轮副作用里对齐过，这次渲染拿到的还是对齐之前的
    const first = rowsOf(store?.getState() ?? null)[0]
    if (wanted) openById(wanted.cardId, wanted.focus)
    else if (openKey === null && first) openCard(first.decision.card, false)
  }

  const handlers = useRef({ onEvent, advance, start })
  useEffect(() => {
    handlers.current = { onEvent, advance, start }
  })
  useEffect(() => store?.on((event) => handlers.current.onEvent(event)), [store])
  useEffect(() => () => window.clearTimeout(asideTimer.current), [])
  useEffect(() => {
    if (ready && !started.current) handlers.current.start()
  }, [ready])

  // 展开一行时把它的卡提到最前，放一边的取回来
  const promoteRow = useRef<(key: DecisionRowKey) => void>(() => undefined)
  useEffect(() => {
    promoteRow.current = (key) => {
      const card = queue.cards.find((row) => rowOf(row) === key)
      if (card) store?.promote(card.id, card)
    }
  })
  useEffect(() => {
    if (ready && openKey !== null) promoteRow.current(openKey)
  }, [ready, openKey])
  // 失败的卡会被状态机放回最前：画着的始终是前牌
  const shown = rows.find((row) => row.key === openKey)?.decision.entry
  useEffect(() => {
    if (shown && state?.queue[0]?.key !== shown.key) store?.promote(shown.card.id)
  }, [shown, state, store])

  // 失败、撤下这类警告用全局提示报出来，同一条只提示一次
  const lastToasted = useRef(0)
  const notice = state?.notice
  useEffect(() => {
    if (!notice || notice.tone !== 'warn' || notice.id <= lastToasted.current) return
    lastToasted.current = notice.id
    toastFailure({ title: noticeText(ctx, notice), error: null, t: i18n.t, detail: null })
  }, [notice, ctx])

  useImperativeHandle(ref, () => ({
    open(cardId, options) {
      const focus = options?.focus ?? true
      if (started.current) openById(cardId, focus)
      else requested.current = { cardId, focus }
    },
    closeCard() {
      if (ownCard === null) return false
      setOwnCard(null)
      return true
    }
  }))

  return {
    store,
    state,
    rows,
    ready,
    failed: queue.isError && queue.data === undefined,
    retry: queue.refetch,
    openCardId: cardOpen,
    toggleCard: (card) => {
      if (cardOpen === card.id) closeOpen()
      else openCard(card, false)
    },
    close() {
      closeOpen()
      if (openKey !== null) focusTask(openKey)
    }
  }
}
