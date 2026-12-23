// dogfood-2 — 复刻 assistant-ui demo message-timing.tsx：AI 回复底部「答复时间」badge，hover 显示
// 首 token 耗时 / 总耗时 / 速度(tok/s) / chunks。数据来自 @assistant-ui/react 的 useMessageTiming()
// —— ai-sdk runtime 自动记录 TTFT/总时/速度/chunks，无需后端。流未完成 / legacy ExternalStore 无
// timing 数据时 (`totalStreamTime===undefined`) render null（自动降级）。放进 ActionBarPrimitive.Root
// 内继承 autohide（hover 才显示）。

import type { FC } from 'react'
import { useMessageTiming } from '@assistant-ui/react'
import { useTranslation } from 'react-i18next'

import { formatDuration } from '@shared/format'
import { cn } from '@shared/lib/cn'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@shared/components/ui/tooltip'

export const MessageTiming: FC<{
  className?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
}> = ({ className, side = 'top' }) => {
  const { t, i18n } = useTranslation()
  const formatMs = (ms: number): string => formatDuration(ms / 1000, i18n.language, 1)
  const timing = useMessageTiming()
  if (timing?.totalStreamTime === undefined) return null

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={t('agentView.timing.label')}
            className={cn(
              'flex h-6 items-center rounded-[var(--r-tag)] px-1.5 text-aux tabular-nums text-ink-fg-3',
              'transition-colors duration-fast hover:bg-ink-4 hover:text-ink-fg-1',
              className
            )}
          >
            {formatDuration(
              timing.totalStreamTime / 1000,
              i18n.language,
              timing.totalStreamTime < 1000 ? 1 : 0
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side={side} sideOffset={8}>
          <div className="grid min-w-[8.5rem] gap-1.5 text-aux">
            {timing.firstTokenTime !== undefined && (
              <div className="flex items-center justify-between gap-4">
                <span className="text-ink-fg-3">{t('agentView.timing.firstToken')}</span>
                <span className="tabular-nums">{formatMs(timing.firstTokenTime)}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-4">
              <span className="text-ink-fg-3">{t('agentView.timing.total')}</span>
              <span className="tabular-nums">{formatMs(timing.totalStreamTime)}</span>
            </div>
            {timing.tokensPerSecond !== undefined && (
              <div className="flex items-center justify-between gap-4">
                <span className="text-ink-fg-3">{t('agentView.timing.speed')}</span>
                <span className="tabular-nums">{timing.tokensPerSecond.toFixed(1)} tok/s</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-4">
              <span className="text-ink-fg-3">{t('agentView.timing.chunks')}</span>
              <span className="tabular-nums">{timing.totalChunks}</span>
            </div>
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
