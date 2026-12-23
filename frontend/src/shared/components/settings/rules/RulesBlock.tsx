// 「规则」：有效规则逐条列出，撤销要二次确认；撤销过的折叠在「已撤销」里，只读。

import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  listStandingRules,
  revokeStandingRule,
  type StandingRuleDto,
  type StandingRuleListData
} from '@shared/api/standingRules'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import { Button } from '@shared/components/ui/button'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { useQueryView } from '@shared/hooks/useQueryView'
import { qk } from '@shared/lib/queryKeys'
import { formatMatterDateTime } from '@shared/lib/matterDerive'
import { STANDING_ACTION_CLASSES } from '@shared/lib/standingRuleVocab'
import { toastFailure } from '@shared/lib/toastFailure'

import { usePageDraft } from '../parts/pageDraft'
import { NewRuleForm, type NewRuleDraft } from './NewRuleForm'
import { RuleSentence } from './RuleSentence'
import { ruleSentenceText } from './ruleText'

const STALE_MS = 30_000

export function RulesBlock({
  windowSeconds
}: {
  windowSeconds: number | undefined
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: qk.standingRules.list(),
    queryFn: listStandingRules,
    staleTime: STALE_MS
  })
  const view = useQueryView(query)
  const [draft, setDraft] = usePageDraft<NewRuleDraft | null>('standing-rule', null)
  const [target, setTarget] = React.useState<StandingRuleDto | null>(null)

  const revoke = useMutation({
    mutationFn: (id: number) => revokeStandingRule(id),
    onSuccess: ({ rule }) => {
      client.setQueryData<StandingRuleListData>(qk.standingRules.list(), (cur) =>
        cur
          ? {
              ...cur,
              items: cur.items.filter((item) => item.id !== rule.id),
              revoked: [rule, ...cur.revoked.filter((item) => item.id !== rule.id)]
            }
          : cur
      )
      setTarget(null)
      void client.invalidateQueries({ queryKey: qk.standingRules.list() })
      void client.invalidateQueries({ queryKey: qk.standingRules.hits() })
    },
    onError: (error) =>
      toastFailure({ title: t('settings.standingRules.rules.revokeFailed'), error, t })
  })

  const time = (ms: number): string => formatMatterDateTime(ms, i18n.language)

  return (
    <div data-testid="standing-rules-block">
      <div className="flex items-center justify-between gap-3 py-2.5">
        <h3 className="text-body font-semibold text-ink-fg">
          {t('settings.standingRules.rules.title')}
        </h3>
        {draft === null && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              setDraft({
                actionClass: STANDING_ACTION_CLASSES[0],
                levelChoice: null,
                scopeChoice: null,
                recipientsText: ''
              })
            }
          >
            {t('settings.standingRules.rules.new')}
          </Button>
        )}
      </div>

      {draft !== null && (
        <NewRuleForm
          draft={draft}
          onDraftChange={setDraft}
          windowSeconds={windowSeconds}
          onClose={() => setDraft(null)}
        />
      )}

      <QueryBoundary
        view={view}
        errorTitle={t('settings.standingRules.rules.loadFailed')}
        empty={null}
      >
        {({ items, revoked }) => (
          <>
            {items.length === 0 ? (
              <p className="pb-2.5 text-aux text-ink-fg-2">
                {t('settings.standingRules.rules.empty')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
                {items.map((rule) => (
                  <li
                    key={rule.id}
                    className="flex items-start gap-4 py-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <RuleSentence rule={rule} windowSeconds={windowSeconds} />
                      <p className="text-aux text-ink-fg-2">
                        {t('settings.standingRules.rules.hitCount', { count: rule.hit_count })}
                        {' · '}
                        {rule.last_hit_at === null
                          ? t('settings.standingRules.rules.neverHit')
                          : t('settings.standingRules.rules.lastHit', {
                              time: time(rule.last_hit_at)
                            })}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-fail"
                      aria-label={t('settings.standingRules.rules.revokeAria', { id: rule.id })}
                      onClick={() => setTarget(rule)}
                    >
                      {t('settings.standingRules.rules.revoke')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="border-t border-[var(--hairline)] py-2.5">
              <Disclosure title={t('settings.standingRules.rules.revoked.title')}>
                {revoked.length === 0 ? (
                  <p className="text-aux text-ink-fg-2">
                    {t('settings.standingRules.rules.revoked.empty')}
                  </p>
                ) : (
                  <ul className="space-y-3" data-testid="standing-rules-revoked">
                    {revoked.map((rule) => (
                      <li key={rule.id} className="space-y-1">
                        <RuleSentence rule={rule} windowSeconds={windowSeconds} />
                        {rule.revoked_at !== null && (
                          <p className="text-aux text-ink-fg-2">
                            {t('settings.standingRules.rules.revoked.at', {
                              time: time(rule.revoked_at)
                            })}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Disclosure>
            </div>
          </>
        )}
      </QueryBoundary>

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null)
        }}
        title={t('settings.standingRules.rules.revokeTitle')}
        description={
          <>
            {target !== null && ruleSentenceText(t, target, windowSeconds)}
            <span className="mt-2 block">{t('settings.standingRules.rules.revokeBody')}</span>
          </>
        }
        confirmLabel={t('settings.standingRules.rules.revokeConfirm')}
        busy={revoke.isPending}
        onConfirm={() => {
          if (target !== null) revoke.mutate(target.id)
        }}
      />
    </div>
  )
}
