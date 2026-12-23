// 「今天」页的「需要我」：决策牌堆，下面是「已失效」分组（阶段 1B 契约 4.2、4.3）。
//
// 四类待办只在牌堆里作答；批准类卡片只能「打开」，由会话页的审批卡作答。「已失效」的行
// 只有「打开」，没有作答、没有放一边。
//
// 牌堆的 keyboardRoot 是页面持有的 ref：「今天」的快捷键拿它判断这个键该不该让给牌堆。
// 加载中由页面的列表骨架覆盖（决策读模型没落地时整页还在骨架期），这里不再画一份。

import { useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw, TimerOff } from 'lucide-react'

import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { DecisionDeck } from '@shared/decisions/DecisionDeck'
import { DeckNoticeLine } from '@shared/decisions/DeckNoticeLine'
import { deckHeadline, useTextCtx } from '@shared/decisions/deckText'
import { useDeckState } from '@shared/decisions/useDeckStore'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionCardModel, DecisionDeckStore, DecisionItemDto } from '@shared/decisions/types'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { ageLabel } from '@shared/lib/ageLabel'
import { cn } from '@shared/lib/cn'
import type { ProductDeck } from '@shared/components/matters/decisions/useProductDeck'

import { QuickAddPanel } from '../assistant/QuickAddPanel'

export function TodayNeedsMe({
  deck,
  deckRootRef,
  nowMs
}: {
  deck: ProductDeck
  deckRootRef: RefObject<HTMLDivElement | null>
  nowMs: number
}): React.ReactElement | null {
  const { t } = useTranslation()
  const { store, queue, onOpen, onRetry } = deck
  const [column, setColumn] = useState<HTMLDivElement | null>(null)
  const columnWidth = useColumnWidth(column)

  return (
    <div ref={setColumn}>
      {/* 快速添加不依赖决策队列读得出来，读取失败时也挂着 */}
      <QuickAddPanel />
      {queue.isError && queue.data === undefined ? (
        // 整个读取失败且没有缓存：不显示牌堆。有缓存时照常显示上一份。
        <QueryErrorState
          title={t('today.decide.loadFailed')}
          retryLabel={t('common.retry')}
          onRetry={onRetry}
          className="min-h-[200px]"
        />
      ) : (
        <>
          {queue.partial && (
            <div
              role="status"
              data-testid="today-decide-partial"
              className="mb-2 flex items-center gap-2 rounded-[var(--r-ctl)] border border-warn/30 bg-warn/[0.07] py-1.5 pl-3 pr-1.5 text-aux text-ink-fg-2"
            >
              <span className="min-w-0 flex-1">{t('today.decide.partial')}</span>
              <Button variant="ghost" size="sm" className="h-6 shrink-0 px-2" onClick={onRetry}>
                <RefreshCw strokeWidth={2} />
                {t('common.retry')}
              </Button>
            </div>
          )}
          {store !== null && (
            <div ref={deckRootRef} data-testid="today-deck">
              <DecisionDeck
                store={store}
                density="full"
                header={false}
                width={columnWidth > 0 ? columnWidth : undefined}
                keyboard
                keyboardRoot={deckRootRef}
                onOpen={onOpen}
                onRetry={onRetry}
              />
            </div>
          )}
          <TodayExpiredGroup items={queue.data?.items} nowMs={nowMs} onOpen={onOpen} />
        </>
      )}
    </div>
  )
}

/** 标题行里牌堆的动静：处理了几件，刚发生了什么。页首已经说了一共几件，牌堆自己的顶部不画。 */
export function TodayDeckStatus({ store }: { store: DecisionDeckStore }): React.ReactElement {
  const ctx = useTextCtx()
  const state = useDeckState(store)
  return (
    <>
      {state.handled > 0 && state.queue.length > 0 && (
        <span className="shrink-0 text-aux text-ink-fg-3">{deckHeadline(ctx, state)}</span>
      )}
      <DeckNoticeLine ctx={ctx} notice={state.notice} />
    </>
  )
}

/** 栏宽：卡和这一栏一样宽。测不出（0）时用牌堆自己的缺省卡宽。 */
function useColumnWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!el) return undefined
    const measure = (): void => setWidth(el.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  return width
}

/** ISO 转成「月/日 时:分」；认不出的返回空串。和读模型的牌面同一种写法。 */
function formatDateTime(iso: string, locale: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/**
 * 「已失效」：只放批准类卡（读模型的 `bucket='expired'`）。等待时刻倒序，不按紧急程度设色。
 * 为空时整组不显示。
 */
function TodayExpiredGroup({
  items,
  nowMs,
  onOpen
}: {
  items: readonly DecisionItemDto[] | undefined
  nowMs: number
  /** 走批准类卡的打开规则：打开会话页，由那里的审批卡显示失效状态 */
  onOpen: (card: DecisionCardModel) => void
}): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const cards = useMemo(
    () =>
      (items ?? [])
        .filter((dto) => dto.bucket === 'expired' && dto.kind === 'approve')
        .sort((a, b) => b.waiting_since_ms - a.waiting_since_ms)
        .map((dto) =>
          toDecisionCard(dto, t, { formatDateTime: (iso) => formatDateTime(iso, i18n.language) })
        ),
    [items, t, i18n.language]
  )
  if (cards.length === 0) return null
  return (
    <div data-testid="today-expired" className="mt-3">
      <p className="pb-1 pt-1.5 text-aux text-ink-fg-3">{t('today.expired.title')}</p>
      {cards.map((card) => (
        <ExpiredRow key={card.id} card={card} nowMs={nowMs} onOpen={onOpen} />
      ))}
    </div>
  )
}

function ExpiredRow({
  card,
  nowMs,
  onOpen
}: {
  card: DecisionCardModel
  nowMs: number
  onOpen: (card: DecisionCardModel) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const smallCls = useCjkMonoSwap('text-meta')
  const waitingSince = card.dto?.waiting_since_ms ?? 0
  return (
    <div data-testid="today-expired-item" className="flex items-center gap-3 py-[7px] pr-1">
      <span className="grid size-5 shrink-0 place-items-center text-ink-fg-3">
        <TimerOff size={16} strokeWidth={2} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body text-ink-fg">{card.title}</span>
        <span className={cn('text-ink-fg-3', smallCls)}>{t('today.expired.reason')}</span>
      </span>
      {waitingSince > 0 && (
        <span className={cn('shrink-0 tabular-nums text-ink-fg-3', smallCls)}>
          {ageLabel(t, Math.max(0, nowMs - waitingSince))}
        </span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-today-row={card.id}
        onClick={() => onOpen(card)}
      >
        {t('today.expired.open')}
      </Button>
    </div>
  )
}
