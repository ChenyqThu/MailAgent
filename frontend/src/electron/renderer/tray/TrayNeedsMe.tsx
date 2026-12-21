// 托盘弹窗的「需要我」分段：一句状态、紧凑牌堆、快速添加。
//
// 牌堆和「今天」页用同一个 useProductDeck，作答走同一组 createDecisionActions，
// 弹窗里不新建任何写请求。批准类卡只有「打开」，点了只发一条 tray:action。
// 卡片标题、背景都按文本节点显示；状态句只用数字和本地文案。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'

import { useProductDeck } from '@shared/components/matters/decisions/useProductDeck'
import { useRunningItemDispatches } from '@shared/components/matters/hooks'
import { QuickAddPanel } from '@shared/components/today/assistant/QuickAddPanel'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { knownCount, useQueryView } from '@shared/hooks/useQueryView'
import { DecisionDeck } from '@shared/decisions/DecisionDeck'

import { openFromTray, type TrayFocusTarget } from './trayActions'

export interface TrayFocusRequest {
  target: TrayFocusTarget
  /** 每次 `tray:opened` 加一；同一个目标连续两次打开也要再移一次焦点 */
  seq: number
}

interface TrayNeedsMeProps {
  focusRequest: TrayFocusRequest
  /** 状态句下面的挂载位 */
  statusSlot?: React.ReactNode
  onOpenMain: () => void
}

export function TrayNeedsMe({
  focusRequest,
  statusSlot,
  onOpenMain
}: TrayNeedsMeProps): React.ReactElement {
  const { t } = useTranslation()
  const { store, queue, onOpen, onRetry } = useProductDeck({}, openFromTray, 'today')
  const running = useRunningItemDispatches()
  const runningView = useQueryView(running)
  const deckRef = React.useRef<HTMLDivElement>(null)
  const quickAddRef = React.useRef<HTMLDivElement>(null)

  const failed = queue.isError && queue.data === undefined
  const needsMe = queue.cards.length
  const working = knownCount(runningView, (data) => data.items.length)
  const runningFailed = runningView.status === 'error'

  // 只在弹窗刚打开时移一次焦点；牌堆还没读回来就等它读回来，读完仍没有目标就放弃，
  // 之后到达的新内容不抢焦点。
  const handledSeq = React.useRef(0)
  React.useEffect((): void => {
    if (handledSeq.current === focusRequest.seq) return
    const el =
      focusRequest.target === 'quick-add'
        ? quickAddRef.current?.querySelector<HTMLElement>('textarea')
        : deckRef.current?.querySelector<HTMLElement>('[data-deck]')
    if (el) {
      el.focus({ preventScroll: true })
      handledSeq.current = focusRequest.seq
    } else if (!queue.isLoading && (failed || store !== null)) {
      handledSeq.current = focusRequest.seq
    }
  })

  // 「需要我」大于 0 时不用等「正在做」；为 0 时要两个数都读到才能说「没有事情在等」。
  const status = failed
    ? t('tray.needsMe.failed')
    : queue.isLoading
      ? t('tray.loading')
      : needsMe > 0
        ? t('tray.needsMe.some', { n: needsMe })
        : runningFailed
          ? t('tray.needsMe.failed')
          : working === null
            ? t('tray.loading')
            : working > 0
              ? t('tray.needsMe.working', { n: working })
              : t('tray.needsMe.idle')
  const showRetry = failed || (needsMe === 0 && runningFailed)

  return (
    <div data-testid="tray-needs-me" className="flex flex-col gap-2.5 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p role="status" className="min-w-0 truncate text-aux font-medium text-ink-fg">
          {status}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {showRetry && (
            <button
              type="button"
              onClick={failed ? onRetry : () => runningView.status === 'error' && runningView.retry()}
              className="inline-flex items-center rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2 py-0.5 text-aux font-medium text-ink-fg-1 transition-colors hover:bg-ink-3"
            >
              {t('common.retry')}
            </button>
          )}
          <HoverTip asChild side="bottom" text={t('tray.openApp')}>
            <button
              type="button"
              onClick={onOpenMain}
              aria-label={t('tray.openApp')}
              className="inline-flex size-6 items-center justify-center rounded-md text-ink-fg-2 transition-colors hover:bg-ink-3 hover:text-ink-fg"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </button>
          </HoverTip>
        </div>
      </div>
      <div data-testid="tray-needs-me-slot">{statusSlot}</div>
      {!failed && store !== null && (
        <div ref={deckRef} data-testid="tray-deck">
          <DecisionDeck
            store={store}
            density="compact"
            keyboard
            keyboardRoot={deckRef}
            onOpen={onOpen}
            onRetry={onRetry}
          />
        </div>
      )}
      <div ref={quickAddRef}>
        <QuickAddPanel alwaysOpen />
      </div>
    </div>
  )
}
