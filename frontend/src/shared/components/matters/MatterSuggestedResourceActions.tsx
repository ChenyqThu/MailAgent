import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Check, CheckCheck, Loader2, Sparkles, X, XCircle } from 'lucide-react'

import type { Matter, MatterResourceListItem } from '@shared/api/types/matter'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { toastSuccess } from '@shared/state/toast'

import { useMattersApi } from './hooks'
import { matterResourceTitle } from './matterResource'
import { useMatterMutation } from './matterMutation'
import { MATTER_LOW_CONFIDENCE } from './matterVocab'
import { toastMatterFailure } from './matterWriteErrorText'
import { useRejectSuggestions } from './suggestionReject'

interface MatterSuggestedResourceActionsProps {
  matter: Matter
  item: MatterResourceListItem
  onChanged(): void
  compact?: boolean
}

export function MatterSuggestedResourceActions({
  matter,
  item,
  onChanged,
  compact = false
}: MatterSuggestedResourceActionsProps): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMattersApi()
  const suggested = item.link.confirmed_at === null
  const reason = suggestionReason(item, t)
  const confidence = item.link.confidence

  const confirm = useMatterMutation({
    matterId: matter.public_id,
    mutationFn: () =>
      api.patchResource(
        matter.public_id,
        item.resource.id,
        { confirmed: true },
        { expectedVersion: matter.version, reason: 'user_confirmed_resource_suggestion' }
      ),
    // G-33 —— 设计 §2.23「已正式关联 · 解除关联不会删除原始资料」。此前确认建议是**静默**的，
    // 用户点完只看到那条建议从列表里消失，不知道它去了哪。
    // 🔴 不带撤销：设计那张表没给这一格配撤销，且"撤销确认"会把资料退回建议态 —— 与「取消
    // 关联」是两件事，混在同一颗按钮里只会让人误删关联。
    onSuccess: () => {
      toastSuccess(t('matters.resource.suggestionConfirmed'))
      onChanged()
    },
    onError: (error) => toastMatterFailure(t('matters.resource.suggestionActionFailed'), error, t)
  })
  const reject = useRejectSuggestions(matter)

  if (!suggested) return null
  const pending = confirm.isPending

  return (
    <div
      data-testid={`matter-resource-suggestion-${item.resource.id}`}
      className={compact ? 'mt-1.5' : 'mt-2'}
    >
      <div className="flex items-start gap-1.5 text-meta leading-5 text-ai">
        <Sparkles size={11} className="mt-1 shrink-0" />
        <span className="min-w-0 flex-1">
          {reason}
          {confidence === null ? null : (
            <HoverTip asChild text={t('matters.review.confidenceHint')}>
              <span
                className={cn(
                  'ml-1 whitespace-nowrap',
                  confidence < MATTER_LOW_CONFIDENCE ? 'text-warn' : 'text-ink-fg-3'
                )}
              >
                ·{' '}
                {t('matters.resource.suggestionConfidence', {
                  value: Math.round(confidence * 100)
                })}
              </span>
            </HoverTip>
          )}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-disabled={pending || undefined}
          aria-busy={pending || undefined}
          onClick={(event) => {
            event.stopPropagation()
            if (!pending) confirm.mutate()
          }}
          className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] bg-ai px-2 py-1 text-meta font-medium text-white aria-busy:cursor-progress"
        >
          {pending ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
          {t('matters.resource.confirmSuggestion')}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={(event) => {
            event.stopPropagation()
            focusNextReject(event.currentTarget)
            reject([item])
          }}
          data-suggestion-reject=""
          className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] border border-ink-border px-2 py-1 text-meta text-ink-fg-2 hover:bg-ink-3 disabled:opacity-50"
        >
          <X size={11} />
          {t('matters.resource.rejectSuggestion')}
        </button>
      </div>
    </div>
  )
}

/** 这一行马上消失，焦点先交给相邻一条的同一个按钮，键盘可以接着往下处理。 */
function focusNextReject(button: HTMLElement): void {
  const buttons = [...document.querySelectorAll<HTMLElement>('[data-suggestion-reject]')]
  const index = buttons.indexOf(button)
  const next = buttons[index + 1] ?? buttons[index - 1]
  next?.focus({ preventScroll: true })
}

interface MatterSuggestedResourceBulkActionsProps {
  matter: Matter
  resources: readonly MatterResourceListItem[]
  onChanged(): void
}

/**
 * 「全部确认」/「全部忽略」。
 *
 * 0812 dogfood 的第二条 P0：「用事项对话 agent 创建的一大堆关联，只能一个一个关联」——
 * 逐条口是一份建议一次版本推进，Agent 一轮挂十几份就等于把版本号推十几格，中间任何一次
 * 错位都撞乐观锁。整批口是**一次校验一次推进**，两个问题同一个病根。
 *
 * 逐条钮**保留**（用户要挑着来），这里只收「全要 / 全不要」这两种最常见的整批处置。
 */
export function MatterSuggestedResourceBulkActions({
  matter,
  resources,
  onChanged
}: MatterSuggestedResourceBulkActionsProps): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMattersApi()
  const suggested = resources.filter((item) => item.link.confirmed_at === null)
  const reject = useRejectSuggestions(matter)

  const confirm = useMatterMutation({
    matterId: matter.public_id,
    mutationFn: () =>
      api.bulkResolveResourceSuggestions(
        matter.public_id,
        { action: 'confirm', resourceIds: suggested.map((item) => item.resource.id) },
        {
          expectedVersion: matter.version,
          reason: 'user_bulk_confirmed_resource_suggestions'
        }
      ),
    onSuccess: (result) => {
      // 「跳过 M 条」不是错误，但也不能不说 —— 建议列表是异步刷新的，用户点的时候手里那份
      // 必然可能带上刚被别处处置掉的条目。
      toastSuccess(
        t('matters.resource.bulkConfirmDone', {
          applied: result.counts.applied,
          skipped: result.counts.skipped
        })
      )
      onChanged()
    },
    onError: (error) => toastMatterFailure(t('matters.resource.suggestionActionFailed'), error, t)
  })

  if (suggested.length === 0) return null
  const busy = confirm.isPending

  return (
    <div
      data-testid="matter-resource-suggestion-bulk"
      className="mb-3 flex flex-wrap items-center gap-2 rounded-[var(--r-card)] border border-ai/25 bg-ai/[0.06] px-3 py-2"
    >
      <Sparkles size={13} className="shrink-0 text-ai" />
      <span className="min-w-0 flex-1 text-meta text-ink-fg-1">
        {t('matters.resource.bulkPrompt', { count: suggested.length })}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => confirm.mutate()}
        className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] bg-ai px-2.5 py-1 text-meta font-medium text-white disabled:opacity-50"
      >
        {busy ? <Loader2 size={11} className="animate-spin" /> : <CheckCheck size={11} />}
        {t('matters.resource.bulkConfirm')}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => reject(suggested)}
        className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] border border-ink-border px-2.5 py-1 text-meta text-ink-fg-2 hover:bg-ink-3 disabled:opacity-50"
      >
        <XCircle size={11} />
        {t('matters.resource.bulkReject')}
      </button>
    </div>
  )
}

function suggestionReason(item: MatterResourceListItem, t: TFunction): string {
  const reason = item.link.provenance.reason
  return typeof reason === 'string' && reason.trim()
    ? reason
    : matterResourceTitle(item.resource, t)
}
