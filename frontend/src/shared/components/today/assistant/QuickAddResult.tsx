// 快速添加的结果区（阶段 2 契约 10.6）：这一次拆出来的建议，每行一个标题和一个「开始」。
//
// 「开始」按建议的推荐归属调接口（快速添加缺省是「我来做」）；点过的行变成「已开始」。
// 没处理的建议本来就在牌堆里，这里不提供「稍后」「不需要」。
// 标题来自模型或用户粘贴的原文，只按纯文本渲染（契约 S7）；行标题和按钮文字取自牌面映射，
// 和牌堆里同一张卡的说法一致。

import { useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { motion } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { startSuggestion, type QuickAddData } from '@shared/api/assistant'
import { refreshMatter } from '@shared/components/matters/matterMutation'
import { Button } from '@shared/components/ui/button'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionItemDto } from '@shared/decisions/types'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { MOTION_TOKENS, SPRING_LAYOUT } from '@shared/lib/motion-tokens'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

type RowStatus = 'starting' | 'started'

interface Row {
  id: string
  suggestionId: number
  owner: 'me' | 'agent'
  title: string
  /** 落点：已有事项的名字，或「新事项：…」 */
  where: string
  startLabel: string
}

export function QuickAddResult({
  data,
  onDone
}: {
  data: QuickAddData
  onDone: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const reduceMotion = useReducedMotion()
  const metaCls = useCjkMonoSwap('text-meta')
  const rows = useMemo(() => toRows(data.items, t), [data.items, t])

  // 「全部开始」在循环里要看到最新的行状态，state 是上一次渲染的快照，所以另存一份
  const statusRef = useRef<Readonly<Record<string, RowStatus>>>({})
  const [status, setStatusState] = useState<Readonly<Record<string, RowStatus>>>({})
  const [startingAll, setStartingAll] = useState(false)
  const setStatus = (id: string, next: RowStatus | null): void => {
    const copy = { ...statusRef.current }
    if (next === null) delete copy[id]
    else copy[id] = next
    statusRef.current = copy
    setStatusState(copy)
  }

  /** 开始一行；已开始或正在开始的跳过，返回 false。失败照原样抛出 */
  const startRow = async (row: Row): Promise<boolean> => {
    if (statusRef.current[row.id] !== undefined) return false
    setStatus(row.id, 'starting')
    try {
      const result = await startSuggestion(row.suggestionId, row.owner)
      setStatus(row.id, 'started')
      // refreshMatter 已经包含决策队列
      void Promise.all([
        client.invalidateQueries({ queryKey: qk.assistant.status() }),
        refreshMatter(client, result.suggestion.started_matter_public_id)
      ])
      return true
    } catch (error) {
      setStatus(row.id, null)
      throw error
    }
  }

  const onStart = (row: Row): void => {
    startRow(row).catch((error: unknown) =>
      toastFailure({ title: t('assistant.quickAdd.startFailed'), error, t })
    )
  }

  /** 依次开始，一条失败不停，结束后汇总 */
  const onStartAll = async (): Promise<void> => {
    setStartingAll(true)
    let ok = 0
    let failed = 0
    for (const row of rows) {
      try {
        if (await startRow(row)) ok += 1
      } catch {
        failed += 1
      }
    }
    setStartingAll(false)
    if (failed === 0) toastSuccess(t('assistant.quickAdd.startAllDone', { count: ok }))
    else
      toastFailure({
        title: t('assistant.quickAdd.startAllPartial', { ok, failed }),
        error: null,
        t,
        detail: null
      })
  }

  const remaining = rows.some((row) => status[row.id] !== 'started')

  return (
    <div data-testid="quick-add-result" className="mt-3 border-t border-ink-border-soft pt-3">
      {data.fallback && (
        <p
          data-testid="quick-add-fallback"
          role="status"
          className={cn('mb-2 text-ink-fg-2', metaCls)}
        >
          {t('assistant.quickAdd.fallback')}
        </p>
      )}
      {rows.length === 0 ? (
        <p className={cn('text-ink-fg-3', metaCls)}>{t('assistant.quickAdd.empty')}</p>
      ) : (
        <ul aria-label={t('assistant.quickAdd.resultLabel')} className="flex flex-col gap-1.5">
          {rows.map((row, index) => {
            const rowStatus = status[row.id]
            return (
              <motion.li
                key={row.id}
                data-testid="quick-add-row"
                initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : {
                        ...SPRING_LAYOUT,
                        delay:
                          (Math.min(index, MOTION_TOKENS.deal.maxStagger) *
                            MOTION_TOKENS.deal.stagger) /
                          1000
                      }
                }
                className="flex items-center gap-2.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-fg/[0.035] px-3 py-2"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-aux font-medium text-ink-fg">{row.title}</span>
                  {row.where !== '' && (
                    <span className="truncate text-micro text-ink-fg-3">{row.where}</span>
                  )}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-6 shrink-0 px-2"
                  disabled={rowStatus === 'started' || startingAll}
                  pending={rowStatus === 'starting'}
                  onClick={() => onStart(row)}
                >
                  {rowStatus === 'started' ? t('assistant.quickAdd.started') : row.startLabel}
                </Button>
              </motion.li>
            )
          })}
        </ul>
      )}
      <div className="mt-3 flex justify-end gap-2">
        {rows.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!remaining}
            pending={startingAll}
            onClick={() => void onStartAll()}
          >
            {t('assistant.quickAdd.startAll')}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          {t('assistant.quickAdd.done')}
        </Button>
      </div>
    </div>
  )
}

function toRows(items: readonly DecisionItemDto[], t: TFunction): Row[] {
  return items.flatMap((dto) => {
    const start = dto.start
    if (start === null) return []
    const card = toDecisionCard(dto, t)
    const recommended = card.options.find((option) => option.id === card.recommendedId)
    return [
      {
        id: dto.id,
        suggestionId: start.suggestion_id,
        owner: start.proposed_owner,
        title: card.title,
        // 新事项那一行是牌面背景的第一行（「新事项：…」）；落在已有事项的用事项名
        where:
          start.suggestion_kind === 'matter' ? (card.context[0] ?? '') : card.source.matterTitle,
        startLabel: recommended?.label ?? ''
      }
    ]
  })
}
