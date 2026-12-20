// 产品页面用的牌堆实例（阶段 1B 契约 2.7）：查询结果经 sync 对齐进牌堆，作答经产品出口发出。
//
// 渲染进程开着 StrictMode，开发模式下 effect 会跑两遍：实例在 effect 里创建、在清理函数里释放，
// 用 state 记住当前实例，所以任何时刻只有一个活着的实例。不能在 useState 初始化里创建，否则
// 第一次清理就把唯一的实例释放了。卸载时窗口里还没交出的作答由 dispose 立即交给出口。

import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { createDecisionDeckStore } from '@shared/decisions/store'
import type {
  DecisionCardModel,
  DecisionDeckStore,
  DecisionQueryParams,
  DecisionQueueResult,
  DecisionSurface
} from '@shared/decisions/types'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'

import { useMattersApi } from '../hooks'
import { createDecisionActions, withoutHandedOver } from './decisionActions'

export interface ProductDeck {
  /** 首次渲染时还没有实例 */
  store: DecisionDeckStore | null
  queue: DecisionQueueResult
  onOpen: (card: DecisionCardModel) => void
  /** 不可作答的卡按「重试」：重新请求读模型 */
  onRetry: () => void
}

/** surface：牌堆所在的页面，缺省是「今天」页；事项页传 'matter'，牌面不出「去事项页」 */
export function useProductDeck(
  params: DecisionQueryParams,
  onOpen: (card: DecisionCardModel) => void,
  surface: DecisionSurface = 'today'
): ProductDeck {
  const queue = useDecisionQueue(params, surface)
  const client = useQueryClient()
  const api = useMattersApi()
  const [store, setStore] = useState<DecisionDeckStore | null>(null)

  // 创建实例时用当前这副牌，不让每张卡都从底部「到达」一次
  const cardsRef = useRef(queue.cards)
  useEffect(() => {
    cardsRef.current = queue.cards
  })

  useEffect(() => {
    let disposed = false
    const actions = createDecisionActions({ client, api, isDisposed: () => disposed })
    const next = createDecisionDeckStore({
      cards: withoutHandedOver(cardsRef.current, actions),
      actions
    })
    setStore(next)
    return () => {
      disposed = true
      next.dispose()
      setStore((current) => (current === next ? null : current))
    }
  }, [client, api])

  useEffect(() => {
    store?.sync(withoutHandedOver(queue.cards, store.actions))
  }, [store, queue.cards])

  return { store, queue, onOpen, onRetry: queue.refetch }
}
