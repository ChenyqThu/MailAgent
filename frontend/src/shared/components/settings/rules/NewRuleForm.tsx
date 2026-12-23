// 「新建」表单。档位和范围的选项完全来自预览接口的回答，这里不写死哪一类有哪几档。
// 提交前后端校验失败时按错误码显示本地化的说明，不显示后端的原文。

import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  createStandingRule,
  previewStandingRule,
  type StandingRuleScopeOption
} from '@shared/api/standingRules'
import { Button } from '@shared/components/ui/button'
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group'
import { Surface } from '@shared/components/ui/Surface'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import {
  STANDING_ACTION_CLASSES,
  type StandingActionClass,
  type StandingRuleLevel,
  type StandingScopeKind
} from '@shared/lib/standingRuleVocab'

import { SettingSelect } from '../parts/SettingSelect'
import { RuleSentence } from './RuleSentence'
import {
  actionLabel,
  EMAIL_ACTION_CLASSES,
  isReleaseLevel,
  levelLabel,
  scopeLabel
} from './ruleText'

const MAX_RECIPIENTS = 20
const FORM_ERROR_CODES = [
  'E_RULE_DUPLICATE',
  'E_RULE_LIMIT',
  'E_RULE_LEVEL_NOT_ALLOWED',
  'E_INVALID_ARG'
]

const textareaClass =
  'w-full rounded-[var(--r-ctl)] border border-ink-border input-surface px-3 py-1.5 font-mono text-aux text-ink-fg ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'

const scopeKey = (s: StandingRuleScopeOption): string =>
  `${s.scope_kind}:${s.scope_matter_id ?? ''}:${s.scope_agent_id ?? ''}`

function parseRecipients(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/[\s,;，；]+/)) {
    if (part !== '' && !out.includes(part)) out.push(part)
  }
  return out
}

export interface NewRuleDraft {
  actionClass: StandingActionClass
  levelChoice: string | null
  scopeChoice: string | null
  recipientsText: string
}

export function NewRuleForm({
  draft,
  onDraftChange,
  windowSeconds,
  onClose
}: {
  draft: NewRuleDraft
  onDraftChange: (draft: NewRuleDraft) => void
  windowSeconds: number | undefined
  onClose: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { actionClass, levelChoice, scopeChoice, recipientsText } = draft
  const [problem, setProblem] = React.useState<string | null>(null)

  const preview = useQuery({
    queryKey: qk.standingRules.preview(actionClass),
    queryFn: () => previewStandingRule({ action_class: actionClass }),
    staleTime: 0
  })
  const answer = preview.data
  const levels = answer?.levels ?? []
  const level =
    levelChoice !== null && levels.includes(levelChoice) ? levelChoice : (levels[0] ?? null)
  // 放行档只接受全局范围（契约 4.5）
  const scopes = (answer?.scopes ?? []).filter(
    (s) => level === null || !isReleaseLevel(level) || s.scope_kind === 'global'
  )
  const scope = scopes.find((s) => scopeKey(s) === scopeChoice) ?? scopes[0] ?? null
  const email = EMAIL_ACTION_CLASSES.includes(actionClass)
  const recipients = email ? parseRecipients(recipientsText) : []

  const create = useMutation({
    mutationFn: () => {
      if (level === null || scope === null) throw new Error('form incomplete')
      return createStandingRule({
        action_class: actionClass,
        level: level as StandingRuleLevel,
        scope_kind: scope.scope_kind as StandingScopeKind,
        scope_matter_id: scope.scope_matter_id,
        scope_agent_id: scope.scope_agent_id,
        recipients: recipients.length > 0 ? recipients : null,
        created_via: 'settings'
      })
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: qk.standingRules.list() })
      onClose()
    },
    onError: (error) => {
      const code = asWriteError(error).code ?? ''
      setProblem(
        t(`settings.standingRules.form.error.${FORM_ERROR_CODES.includes(code) ? code : 'unknown'}`)
      )
    }
  })

  const submit = (event: React.FormEvent): void => {
    event.preventDefault()
    if (level === null || scope === null) return
    if (level === 'allow_if' && recipients.length === 0) {
      setProblem(t('settings.standingRules.form.recipientsRequired'))
      return
    }
    if (recipients.length > MAX_RECIPIENTS) {
      setProblem(t('settings.standingRules.form.error.E_INVALID_ARG'))
      return
    }
    setProblem(null)
    create.mutate()
  }

  const ready = answer !== undefined && level !== null && scope !== null

  return (
    <Surface className="mb-2.5">
      <form
        onSubmit={submit}
        className="space-y-3"
        aria-label={t('settings.standingRules.form.title')}
      >
        <div className="text-aux font-semibold text-ink-fg">
          {t('settings.standingRules.form.title')}
        </div>

        <div className="grid gap-1">
          <label htmlFor="standing-rule-action" className="text-aux text-ink-fg-1">
            {t('settings.standingRules.form.action')}
          </label>
          <SettingSelect<StandingActionClass>
            id="standing-rule-action"
            ariaLabel={t('settings.standingRules.form.action')}
            className="justify-self-start"
            value={actionClass}
            options={STANDING_ACTION_CLASSES.map((value) => ({
              value,
              label: actionLabel(t, value)
            }))}
            onChange={(next) => {
              onDraftChange({ ...draft, actionClass: next })
              setProblem(null)
            }}
          />
        </div>

        {preview.isError && (
          <p role="alert" className="text-aux text-warn">
            {t('settings.standingRules.form.previewFailed')}
          </p>
        )}
        {preview.isPending && (
          <p className="text-aux text-ink-fg-2">
            {t('settings.standingRules.form.previewLoading')}
          </p>
        )}
        {answer !== undefined && levels.length === 0 && (
          <p className="text-aux text-ink-fg-2">{t('settings.standingRules.form.levelNone')}</p>
        )}

        {levels.length > 0 && (
          <div className="grid gap-1.5">
            <span id="standing-rule-level-label" className="text-aux text-ink-fg-1">
              {t('settings.standingRules.form.level')}
            </span>
            <RadioGroup
              aria-labelledby="standing-rule-level-label"
              value={level ?? ''}
              onValueChange={(value) => {
                onDraftChange({ ...draft, levelChoice: value })
                setProblem(null)
              }}
              className="flex flex-wrap gap-x-4 gap-y-1.5"
            >
              {levels.map((value) => (
                <label key={value} className="flex items-center gap-1.5 text-aux text-ink-fg">
                  <RadioGroupItem value={value} aria-label={levelLabel(t, value)} />
                  <span aria-hidden>{levelLabel(t, value)}</span>
                </label>
              ))}
            </RadioGroup>
          </div>
        )}

        {scopes.length > 0 && (
          <div className="grid gap-1">
            <label htmlFor="standing-rule-scope" className="text-aux text-ink-fg-1">
              {t('settings.standingRules.form.scope')}
            </label>
            <SettingSelect<string>
              id="standing-rule-scope"
              ariaLabel={t('settings.standingRules.form.scope')}
              className="justify-self-start"
              value={scope !== null ? scopeKey(scope) : ''}
              options={scopes.map((s) => ({ value: scopeKey(s), label: scopeLabel(t, s) }))}
              onChange={(value) => onDraftChange({ ...draft, scopeChoice: value })}
            />
          </div>
        )}

        {email && (
          <div className="grid gap-1">
            <label htmlFor="standing-rule-recipients" className="text-aux text-ink-fg-1">
              {t('settings.standingRules.form.recipients')}
            </label>
            <textarea
              id="standing-rule-recipients"
              rows={3}
              value={recipientsText}
              onChange={(e) => onDraftChange({ ...draft, recipientsText: e.target.value })}
              className={textareaClass}
              spellCheck={false}
            />
            <span className="text-aux text-ink-fg-2">
              {t('settings.standingRules.form.recipientsHelper')}
            </span>
          </div>
        )}

        {ready && (
          <RuleSentence
            rule={{
              action_class: actionClass,
              level,
              scope_kind: scope.scope_kind,
              scope_matter_id: scope.scope_matter_id,
              scope_matter_public_id: scope.scope_matter_public_id,
              scope_agent_id: scope.scope_agent_id,
              recipients: recipients.length > 0 ? recipients : null
            }}
            windowSeconds={windowSeconds}
            floors={answer.floors}
          />
        )}

        {problem !== null && (
          <p role="alert" className="text-aux text-warn" data-testid="standing-rule-form-problem">
            {problem}
          </p>
        )}

        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!ready} pending={create.isPending}>
            {t('settings.standingRules.form.submit')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={create.isPending}
            onClick={onClose}
          >
            {t('settings.standingRules.form.cancel')}
          </Button>
        </div>
      </form>
    </Surface>
  )
}
