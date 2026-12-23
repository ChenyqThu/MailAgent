// S2 W1 — 自动化策略 (exec whitelist rules) subsection

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { formatDate, formatRelativeTime } from '@shared/format'
import type { ExecPolicyRule } from '@shared/api/types'
import { toastSuccess } from '@shared/state/toast'
import { deferCommit, setDeferredHidden, useDeferredHidden } from '@shared/lib/deferredCommit'
import { inOrder } from '@shared/lib/inOrder'
import { ignoreNotFound } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { Loader2, X } from '@shared/components/icons'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Switch } from '@shared/components/ui/switch'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText } from '@shared/components/ui/StatusText'

import { Section } from '../parts/Section'
import { fetchExecPolicyEnabled } from './shared'

/** Human-readable one-line summary of a structured matcher (read-only display; the model can't
 *  create rules, and narrowing = delete + recreate — so no editable form here). */
function formatMatcher(capability: string, matcher: Record<string, unknown>, t: TFunction): string {
  if (capability === 'exec') {
    const argv0 = typeof matcher.argv0_realpath === 'string' ? matcher.argv0_realpath : '?'
    const tmpl = Array.isArray(matcher.argv_template) ? matcher.argv_template : []
    const args = tmpl
      .map((it) => {
        const o = it as { pin?: unknown; any?: unknown }
        return o?.any === true
          ? t('settings.execPolicy.matcher.any')
          : typeof o?.pin === 'string'
            ? o.pin
            : '?'
      })
      .join(' ')
    const cwd =
      typeof matcher.cwd_scope === 'string'
        ? t('settings.execPolicy.matcher.dir', { scope: matcher.cwd_scope })
        : ''
    return `${argv0}${args ? ' ' + args : ''}${cwd}`
  }
  if (capability === 'file_read' || capability === 'file_write') {
    return typeof matcher.realpath_prefix === 'string' ? matcher.realpath_prefix : '?'
  }
  if (capability === 'web') {
    return typeof matcher.origin === 'string' ? matcher.origin : '?'
  }
  return JSON.stringify(matcher)
}

const CAPABILITY_LABEL_KEYS: Record<string, string> = {
  exec: 'settings.execPolicy.capability.exec',
  file_read: 'settings.execPolicy.capability.file_read',
  file_write: 'settings.execPolicy.capability.file_write',
  web: 'settings.execPolicy.capability.web'
}

const POLICY_RULE_HIDE_SCOPE = 'exec-policy-rule'

/** The 自动化策略 management page: list / enable-disable / delete the exec whitelist rules the owner
 *  created via the approval card's "总是允许". Self-gates on execPolicyEnabled (default OFF → null). */
export function ExecPolicySection(): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()

  const { data: enabled } = useQuery<boolean>({
    queryKey: qk.chat.config('execPolicyEnabled'),
    queryFn: fetchExecPolicyEnabled,
    staleTime: 30_000,
    retry: false
  })

  const { data: rules, error, refetch } = useQuery<ExecPolicyRule[]>({
    queryKey: qk.execPolicy.rules(),
    queryFn: () => api.chat.listPolicyRules(),
    enabled: enabled === true,
    staleTime: 10_000
  })

  const hidden = useDeferredHidden(POLICY_RULE_HIDE_SCOPE)

  const writeEnabled = (id: number, next: boolean): Promise<unknown> =>
    inOrder(`exec-policy-rule:${id}`, () => api.chat.setPolicyRuleEnabled(id, next))

  const toggle = useOptimisticMutation({
    mutationFn: ({ rule, next }: { rule: ExecPolicyRule; next: boolean; restoring?: boolean }) =>
      writeEnabled(rule.id, next),
    optimistic: ({ rule, next }) => [
      patchCache<ExecPolicyRule[]>(qk.execPolicy.rules(), (current) =>
        current.map((r) => (r.id === rule.id ? { ...r, enabled: next } : r))
      )
    ],
    errorTitle: ({ rule, restoring }) =>
      restoring
        ? t('settings.execPolicy.restoreFailed')
        : t('settings.toggleFailed', { name: formatMatcher(rule.capability, rule.matcher, t) }),
    onSuccess: (_data, { restoring }) => {
      if (restoring) toastSuccess(t('undo.done'))
    }
  })

  // flag-off (false / undefined) → byte-level no-render (DOM has no section).
  if (!enabled) return null

  // 规则等于免审批，所以点下删除就先停用，撤销窗口内不再放行；窗口结束才真正删掉。
  const onDelete = async (rule: ExecPolicyRule): Promise<void> => {
    const hide = { scope: POLICY_RULE_HIDE_SCOPE, ids: [rule.id] }
    setDeferredHidden(hide.scope, hide.ids, true)
    try {
      await writeEnabled(rule.id, false)
    } catch (error) {
      setDeferredHidden(hide.scope, hide.ids, false)
      toastFailure({ title: t('settings.execPolicy.deleteFailed'), error, t })
      void qc.invalidateQueries({ queryKey: qk.execPolicy.rules() })
      return
    }
    qc.setQueryData<ExecPolicyRule[]>(qk.execPolicy.rules(), (current) =>
      current?.map((r) => (r.id === rule.id ? { ...r, enabled: false } : r))
    )
    deferCommit({
      title: t('settings.execPolicy.deleted'),
      hide,
      commit: async () => {
        await ignoreNotFound(api.chat.deletePolicyRule(rule.id))
        await qc.invalidateQueries({ queryKey: qk.execPolicy.rules() })
      },
      undo: () => {
        if (rule.enabled) toggle.mutate({ rule, next: true, restoring: true })
        else toastSuccess(t('undo.done'))
      },
      undoneTitle: false,
      onError: (error) =>
        toastFailure({ title: t('settings.execPolicy.deleteFailedDisabled'), error, t })
    })
  }

  const content: React.ReactNode = (() => {
    if (error && !rules) {
      return (
        <QueryErrorState
          title={t('settings.execPolicy.loadError')}
          error={error}
          retryLabel={t('common.reload')}
          onRetry={() => void refetch()}
        />
      )
    }
    if (!rules) {
      return (
        <div className="flex items-center gap-2 py-2.5 text-aux text-ink-fg-2">
          <Loader2 className="size-3.5 animate-spin shrink-0" />
          {t('settings.execPolicy.loading')}
        </div>
      )
    }
    const visible = rules.filter((rule) => !hidden.has(String(rule.id)))
    if (visible.length === 0) {
      return (
        <div className="py-2.5 text-aux text-ink-fg-2">{t('settings.execPolicy.empty')}</div>
      )
    }
    return (
      <div className="divide-y divide-[var(--hairline)]">
        {visible.map((rule) => {
          const summary = formatMatcher(rule.capability, rule.matcher, t)
          return (
            <div key={rule.id} className="flex items-start gap-4 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-aux text-ink-fg-2">
                  <span>
                    {rule.capability in CAPABILITY_LABEL_KEYS
                      ? t(CAPABILITY_LABEL_KEYS[rule.capability])
                      : rule.capability}
                  </span>
                  {rule.dangerous && (
                    <StatusText tone="warn">{t('settings.execPolicy.dangerous')}</StatusText>
                  )}
                </div>
                <div className="mt-1 break-all font-mono text-meta text-ink-fg">{summary}</div>
                <div className="mt-0.5 text-aux tabular-nums text-ink-fg-2">
                  {t('settings.execPolicy.hitCount', { count: rule.useCount })}
                  {rule.lastUsedAt && (
                    <span title={formatDate(rule.lastUsedAt, i18n.language)}>
                      {t('settings.execPolicy.lastUsed', {
                        time: formatRelativeTime(rule.lastUsedAt, i18n.language)
                      })}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  checked={rule.enabled}
                  onCheckedChange={(v: boolean) => toggle.mutate({ rule, next: v })}
                  aria-label={t('settings.execPolicy.toggleAria', { rule: summary })}
                />
                <HoverTip
                  asChild
                  text={t('settings.execPolicy.deleteAria', { rule: summary })}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    className="size-7 px-0 text-ink-fg-2"
                    onClick={() => void onDelete(rule)}
                    aria-label={t('settings.execPolicy.deleteAria', { rule: summary })}
                  >
                    <X className="size-3.5" />
                  </Button>
                </HoverTip>
              </div>
            </div>
          )
        })}
      </div>
    )
  })()

  return (
    <Section title={t('settings.execPolicy.title')} helper={t('settings.execPolicy.helper')}>
      {content}
    </Section>
  )
}
