// 事项页的「需要我」：这件事项自己的决策牌堆，放在标签切换之上，任何标签下都看得到。
// 没有待办时整节不显示。四类待办只在这里作答；批准类卡片只能「打开」（阶段 1B 契约 5.1）。
//
// 牌堆实例随事项重建（调用方按事项编号传 key）：换事项时窗口里还没交出的作答由卸载时的
// dispose 立即交给出口，不会被对齐当成「在别处处理」取消。

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useNavigate } from '@tanstack/react-router'

import { DecisionDeck } from '@shared/decisions/DecisionDeck'
import { noticeText, useTextCtx } from '@shared/decisions/deckText'
import { answerUndoNotice } from '@shared/decisions/selectors'
import type { DecisionCardModel, DecisionDeckStore } from '@shared/decisions/types'
import { useDeckState } from '@shared/decisions/useDeckStore'
import i18n from '@shared/i18n'
import { toastFailure } from '@shared/lib/toastFailure'

import { openDecisionTarget } from '../decisions/openDecisionTarget'
import { useProductDeck } from '../decisions/useProductDeck'
import { focusMatterDeck, matterDeckRoot } from './deckRoot'

export interface MatterNeedsMeHandle {
  /**
   * 把这张卡提到牌堆最前并把焦点移过去。卡放一边了就取回来；卡在撤销窗口里、
   * 已提交，或根本不在待办里时什么都不做。
   */
  promote(cardId: string): void
}

interface MatterNeedsMeProps {
  matterId: string
  /** 牌面「打开」提案：打开这份提案的审阅弹窗 */
  onOpenReview(updateId: number): void
  /** 牌面「打开」行动项的反问：滚动到这条行动项 */
  onRevealItem(itemId: number): void
  ref?: Ref<MatterNeedsMeHandle>
}

export function MatterNeedsMe({
  matterId,
  onOpenReview,
  onRevealItem,
  ref
}: MatterNeedsMeProps): React.ReactElement | null {
  const navigate = useNavigate()
  const { store, queue, onOpen, onRetry } = useProductDeck(
    { matter: matterId },
    (card) =>
      openDecisionTarget(card, {
        kind: 'matter',
        navigate: (to) => void navigate({ to }),
        openReview: onOpenReview,
        revealItem: onRevealItem
      }),
    'matter'
  )
  // 这一节原先可能是隐藏的：牌堆下一次渲染才出现，焦点等它出现再移
  const focusRequestRef = useRef(false)

  useImperativeHandle(
    ref,
    () => ({
      promote(cardId) {
        if (!store) return
        store.promote(
          cardId,
          queue.cards.find((card) => card.id === cardId)
        )
        if (!store.getState().queue.some((entry) => entry.card.id === cardId)) return
        if (matterDeckRoot.current) focusMatterDeck()
        else focusRequestRef.current = true
      }
    }),
    [store, queue.cards]
  )

  return store ? (
    <NeedsMeDeck
      store={store}
      focusRequestRef={focusRequestRef}
      onOpen={onOpen}
      onRetry={onRetry}
    />
  ) : null
}

function NeedsMeDeck({
  store,
  focusRequestRef,
  onOpen,
  onRetry
}: {
  store: DecisionDeckStore
  focusRequestRef: React.RefObject<boolean>
  onOpen: (card: DecisionCardModel) => void
  onRetry: () => void
}): React.ReactElement | null {
  const state = useDeckState(store)
  const ctx = useTextCtx()
  // 最后一张答完后撤销窗口还没过：牌堆要留着，撤销条在牌堆里，藏起来就没法撤回了。
  // 不可作答的卡本地放一边没有撤销窗口，撤销入口留到下一条通知出现，这一节也跟着留着（空牌堆加一行撤销）
  const inFlight = state.pending.some((p) => p.phase === 'window' || p.phase === 'committing')
  const visible =
    state.queue.length > 0 || inFlight || answerUndoNotice(state, store.actions) !== null

  // 事项页的键只在焦点进了牌堆之后归牌堆
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    const within = (target: EventTarget | null): boolean =>
      target instanceof Node && matterDeckRoot.current?.contains(target) === true
    const onIn = (event: FocusEvent): void => setFocused(within(event.target))
    const onOut = (event: FocusEvent): void => {
      if (!within(event.relatedTarget)) setFocused(false)
    }
    document.addEventListener('focusin', onIn)
    document.addEventListener('focusout', onOut)
    return () => {
      document.removeEventListener('focusin', onIn)
      document.removeEventListener('focusout', onOut)
    }
  }, [])

  // 带着焦点的按钮随这一节一起移除时浏览器不派发 focusout：区域卸载时自己清掉，
  // 否则这一节再出现时 focused 仍为真，焦点在 body 上的键会被牌堆拿走。
  // 挂上时按当时的焦点位置定：StrictMode 会在焦点移进来之后再走一遍清理和挂载
  const rootRef = useCallback((el: HTMLDivElement | null) => {
    matterDeckRoot.current = el
    setFocused(el !== null && el.contains(document.activeElement))
    return () => {
      matterDeckRoot.current = null
      setFocused(false)
    }
  }, [])

  useEffect(() => {
    if (!visible || !focusRequestRef.current) return
    focusRequestRef.current = false
    focusMatterDeck()
  })

  // 紧凑牌堆不显示状态通知，最后一张卡被撤下后这一节也没有了：警告级通知一律改用全局提示，
  // 同一条只提示一次。文字和牌堆在完整密度下显示的那一句相同
  const lastToasted = useRef(0)
  const notice = state.notice
  useEffect(() => {
    if (!notice || notice.tone !== 'warn' || notice.id <= lastToasted.current) return
    lastToasted.current = notice.id
    toastFailure({ title: noticeText(ctx, notice), error: null, t: i18n.t, detail: null })
  }, [notice, ctx])

  if (!visible) return null
  return (
    <div ref={rootRef} data-testid="matter-needs-me" className="mb-5">
      <DecisionDeck
        store={store}
        density="compact"
        keyboard={focused}
        keyboardRoot={matterDeckRoot}
        onOpen={onOpen}
        onRetry={onRetry}
      />
    </div>
  )
}
