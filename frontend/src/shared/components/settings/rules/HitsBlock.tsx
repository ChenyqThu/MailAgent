// 「放行记录」（契约 6.3 第 1 处）：命中记录按时间倒序，关联了排队邮件的显示发送状态，
// 排队中的有「撤回」。分页用「加载更多」。

import * as React from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { listStandingRuleHits, type StandingRuleHitDto } from '@shared/api/standingRules'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import { Button } from '@shared/components/ui/button'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useQueryView } from '@shared/hooks/useQueryView'
import { formatList } from '@shared/lib/formatList'
import { formatMatterDateTime } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { actionLabel, floorLabel } from './ruleText'

const PAGE_SIZE = 50
const STALE_MS = 30_000
const OUTCOMES = ['allowed', 'denied', 'asked', 'floored']
const SEND_STATUSES = ['pending', 'sending', 'sent', 'failed', 'cancelled']
const CANCEL_REASONS = ['user', 'rule_revoked', 'grant_revoked', 'restart', 'app_quit', 'stale']

interface SendState {
  status: string | null
  reason: string | null
}

function outcomeText(t: TFunction, hit: StandingRuleHitDto): string {
  const base = OUTCOMES.includes(hit.outcome)
    ? t(`settings.standingRules.hits.outcome.${hit.outcome}`)
    : hit.outcome
  return hit.outcome === 'floored' && hit.floor_code !== null
    ? t('common.labelValue', { label: base, value: floorLabel(t, hit.floor_code) })
    : base
}

function basisText(t: TFunction, hit: StandingRuleHitDto): string {
  if (hit.basis === 'task_grant') return t('settings.standingRules.hits.basis.task_grant')
  return hit.rule_id === null
    ? t('settings.standingRules.hits.basis.ruleGone')
    : t('settings.standingRules.hits.basis.rule', { id: hit.rule_id })
}

function sendText(t: TFunction, state: SendState): string {
  if (state.status === null) return t('settings.standingRules.hits.send.unused')
  if (!SEND_STATUSES.includes(state.status)) return state.status
  if (
    state.status === 'cancelled' &&
    state.reason !== null &&
    CANCEL_REASONS.includes(state.reason)
  )
    return t('settings.standingRules.hits.send.cancelledWhy', {
      reason: t(`settings.standingRules.hits.cancelReason.${state.reason}`)
    })
  return t(`settings.standingRules.hits.send.${state.status}`)
}

export function HitsBlock(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const api = useMailApi()
  const query = useInfiniteQuery({
    queryKey: qk.standingRules.hits(),
    queryFn: ({ pageParam }) =>
      listStandingRuleHits(
        pageParam === null ? { limit: PAGE_SIZE } : { limit: PAGE_SIZE, before: pageParam }
      ),
    initialPageParam: null as number | null,
    getNextPageParam: (last) =>
      last.has_more && last.next_cursor !== null && last.next_cursor !== undefined
        ? Number(last.next_cursor)
        : undefined,
    staleTime: STALE_MS
  })
  const view = useQueryView(query, {
    isEmpty: (data) => data.pages.every((p) => p.items.length === 0)
  })
  // 点了「撤回」且接口成功的那些行，重新读取回来之前先显示已撤回
  const [withdrawn, setWithdrawn] = React.useState<ReadonlySet<string>>(new Set())

  const withdraw = useMutation({
    mutationFn: (scheduleId: string) => api.email.cancelScheduledSend(scheduleId),
    onSuccess: (_result, scheduleId) => {
      setWithdrawn((cur) => new Set(cur).add(scheduleId))
      void client.invalidateQueries({ queryKey: qk.standingRules.hits() })
      void client.invalidateQueries({ queryKey: qk.standingRules.list() })
    },
    onError: (error) =>
      toastFailure({ title: t('settings.standingRules.hits.cancelFailed'), error, t })
  })

  return (
    <div data-testid="standing-rule-hits" className="border-t border-ink-border-soft">
      <div className="px-[var(--settings-tile-px,1rem)] py-3">
        <h3 className="text-aux font-medium text-ink-fg">
          {t('settings.standingRules.hits.title')}
        </h3>
      </div>
      <QueryBoundary
        view={view}
        errorTitle={t('settings.standingRules.hits.loadFailed')}
        empty={
          <p className="px-[var(--settings-tile-px,1rem)] pb-3 text-aux text-ink-fg-2">
            {t('settings.standingRules.hits.empty')}
          </p>
        }
      >
        {(data) => (
          <>
            <ul className="divide-y divide-ink-border-soft border-t border-ink-border-soft">
              {data.pages
                .flatMap((page) => page.items)
                .map((hit) => {
                  const state: SendState =
                    hit.schedule_id !== null && withdrawn.has(hit.schedule_id)
                      ? { status: 'cancelled', reason: 'user' }
                      : { status: hit.send_status, reason: hit.cancel_reason }
                  const queued = state.status === 'pending' && hit.schedule_id !== null
                  return (
                    <li
                      key={hit.id}
                      className="flex items-start gap-3 px-[var(--settings-tile-px,1rem)] py-3"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5 text-aux">
                        <p className="text-ink-fg">
                          <span className="font-medium">{outcomeText(t, hit)}</span>
                          {' · '}
                          <span>{actionLabel(t, hit.action_class)}</span>
                        </p>
                        <p className="text-aux text-ink-fg-2">
                          {formatMatterDateTime(hit.created_at, i18n.language)}
                          {' · '}
                          {basisText(t, hit)}
                        </p>
                        {hit.recipients !== null && hit.recipients.length > 0 && (
                          <p className="whitespace-pre-wrap break-all text-aux text-ink-fg-1">
                            {t('common.labelValue', {
                              label: t('settings.standingRules.hits.recipients'),
                              value: formatList(hit.recipients, i18n.language, 'unit')
                            })}
                          </p>
                        )}
                        {hit.subject !== null && (
                          <p className="whitespace-pre-wrap break-words text-aux text-ink-fg-1">
                            {t('common.labelValue', {
                              label: t('settings.standingRules.hits.subject'),
                              value: hit.subject
                            })}
                          </p>
                        )}
                        {(hit.outcome === 'allowed' || hit.schedule_id !== null) && (
                          <p className="text-aux text-ink-fg-1" data-testid="standing-hit-send">
                            {sendText(t, state)}
                          </p>
                        )}
                      </div>
                      {queued && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={t('settings.standingRules.hits.cancelAria')}
                          pending={withdraw.isPending && withdraw.variables === hit.schedule_id}
                          onClick={() => withdraw.mutate(hit.schedule_id as string)}
                        >
                          {t('settings.standingRules.hits.withdraw')}
                        </Button>
                      )}
                    </li>
                  )
                })}
            </ul>
            {query.hasNextPage && (
              <div className="border-t border-ink-border-soft px-[var(--settings-tile-px,1rem)] py-3">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  pending={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  {t('settings.standingRules.hits.loadMore')}
                </Button>
              </div>
            )}
          </>
        )}
      </QueryBoundary>
    </div>
  )
}
