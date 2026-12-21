// 「本任务内授权」：只列有效的（未撤销、未过期），可以撤销。收件人以文本节点显示。

import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  listStandingTaskGrants,
  revokeStandingTaskGrant,
  type StandingTaskGrantListData
} from '@shared/api/standingRules'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import { Button } from '@shared/components/ui/button'
import { useQueryView } from '@shared/hooks/useQueryView'
import { formatList } from '@shared/lib/formatList'
import { formatMatterDateTime } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { taskGrantsKey } from './taskGrantsKey'

export function TaskGrantsBlock(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const query = useQuery({ queryKey: taskGrantsKey, queryFn: listStandingTaskGrants })
  const view = useQueryView(query, { isEmpty: (data) => data.items.length === 0 })

  const revoke = useMutation({
    mutationFn: (id: number) => revokeStandingTaskGrant(id),
    onSuccess: ({ grant }) => {
      client.setQueryData<StandingTaskGrantListData>(taskGrantsKey, (cur) =>
        cur ? { ...cur, items: cur.items.filter((item) => item.id !== grant.id) } : cur
      )
      void client.invalidateQueries({ queryKey: taskGrantsKey })
      void client.invalidateQueries({ queryKey: qk.standingRules.hits() })
    },
    onError: (error) =>
      toastFailure({ title: t('settings.standingRules.taskGrants.revokeFailed'), error, t })
  })

  return (
    <div data-testid="standing-task-grants" className="border-t border-ink-border-soft">
      <div className="space-y-0.5 px-[var(--settings-tile-px,1rem)] py-3">
        <h3 className="text-aux font-medium text-ink-fg">
          {t('settings.standingRules.taskGrants.title')}
        </h3>
        <p className="text-aux text-ink-fg-2">{t('settings.standingRules.taskGrants.helper')}</p>
      </div>
      <QueryBoundary
        view={view}
        errorTitle={t('settings.standingRules.taskGrants.loadFailed')}
        empty={
          <p className="px-[var(--settings-tile-px,1rem)] pb-3 text-aux text-ink-fg-2">
            {t('settings.standingRules.taskGrants.empty')}
          </p>
        }
      >
        {({ items }) => (
          <ul className="divide-y divide-ink-border-soft border-t border-ink-border-soft">
            {items.map((grant) => (
              <li
                key={grant.id}
                className="flex items-start gap-3 px-[var(--settings-tile-px,1rem)] py-3"
              >
                <div className="min-w-0 flex-1 space-y-0.5 text-aux">
                  <p className="text-ink-fg">
                    {t('settings.standingRules.taskGrants.session', { id: grant.session_id })}
                  </p>
                  <p className="whitespace-pre-wrap break-all text-ink-fg-1">
                    {t('common.labelValue', {
                      label: t('settings.standingRules.taskGrants.recipients'),
                      value: formatList(grant.recipients, i18n.language, 'unit')
                    })}
                  </p>
                  <p className="text-ink-fg-2">
                    {t('settings.standingRules.taskGrants.expires', {
                      time: formatMatterDateTime(grant.expires_at, i18n.language)
                    })}
                    {' · '}
                    {t('settings.standingRules.taskGrants.used', { count: grant.use_count })}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={t('settings.standingRules.taskGrants.revokeAria', {
                    id: grant.session_id
                  })}
                  pending={revoke.isPending && revoke.variables === grant.id}
                  onClick={() => revoke.mutate(grant.id)}
                >
                  {t('settings.standingRules.taskGrants.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </QueryBoundary>
    </div>
  )
}
