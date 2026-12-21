// 审批卡上的「以后这类……」：人批准或拒绝之后才出现的入口，点开是一张面板，把这次的工具和收件人
// 交给预览接口，按它的回答选档位和范围，建一条常设规则（阶段 4 契约 7.2）。
//
// 🔴 面板里的选项只来自预览回答；那句话只由固定文案和结构化字段拼出（S13），收件人以文本节点逐条
// 列出。传给预览和新建接口的只有工具名、收件人、会话编号、助手编号、调用编号：主题、正文、
// 模型写的说明文字都不进请求。
// 建立后只影响以后的同类调用，不碰这张卡的批准、拒绝、倒计时和撤销。

import { useId, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getProactiveSettings } from '@shared/api/assistant'
import {
  createStandingRule,
  previewStandingRule,
  type StandingRuleCreateBody,
  type StandingRulePreviewBody,
  type StandingRuleScopeOption
} from '@shared/api/standingRules'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@shared/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group'
import { qk } from '@shared/lib/queryKeys'
import {
  STANDING_ACTION_CLASSES,
  STANDING_RULE_LEVELS,
  STANDING_RULE_TOOLS,
  type StandingActionClass,
  type StandingRuleLevel,
  type StandingScopeKind
} from '@shared/lib/standingRuleVocab'

import {
  floorLabels,
  isMailClass,
  isReleaseLevel,
  ruleSentence,
  type RecipientMode
} from './ruleSentence'

export interface RuleFromCardSheetProps {
  toolName: string
  /** 这次工具调用的编号，只作审计（`created_ref`） */
  toolCallId: string
  /** 人对这张卡的决定；还在等人决定、过期、没有决定记录时为 null，入口不出现 */
  decision: 'approved' | 'rejected' | null
  /** 实际发出（或被拒绝时卡上显示）的收件人；只有邮件有 */
  recipients?: readonly string[]
  sessionId?: number | null
  agentId?: string | null
}

const SETTINGS_STALE_MS = 30_000

function isRuleTool(toolName: string): boolean {
  return (STANDING_RULE_TOOLS as readonly string[]).includes(toolName)
}

function isActionClass(value: string): value is StandingActionClass {
  return (STANDING_ACTION_CLASSES as readonly string[]).includes(value)
}

function scopeKey(scope: StandingRuleScopeOption): string {
  return `${scope.scope_kind}:${scope.scope_matter_id ?? ''}:${scope.scope_agent_id ?? ''}`
}

function isScopeKind(value: string): value is StandingScopeKind {
  return value === 'global' || value === 'matter' || value === 'agent'
}

function errorCodeOf(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

const KNOWN_CREATE_ERRORS = [
  'E_RULE_DUPLICATE',
  'E_RULE_LIMIT',
  'E_RULE_LEVEL_NOT_ALLOWED',
  'E_INVALID_ARG'
] as const

export function RuleFromCardSheet(props: RuleFromCardSheetProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [created, setCreated] = useState(false)

  if (props.decision === null || !isRuleTool(props.toolName)) return null

  if (created) {
    return (
      <div data-testid="rule-from-card-created" className="mt-2 text-aux text-ink-fg-2">
        <span className="font-medium text-ok">{t('chat.standingRules.created')}</span>
        <span className="ml-1.5">{t('chat.standingRules.createdHint')}</span>
      </div>
    )
  }

  return (
    <div className="mt-2">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <button
            type="button"
            data-testid="rule-from-card-entry"
            className="rounded-md text-aux text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            {t('chat.standingRules.entry')}
          </button>
        </DialogTrigger>
        <DialogContent
          dismiss="free"
          className="max-w-md motion-reduce:animate-none"
          overlayClassName="motion-reduce:animate-none"
          data-testid="rule-from-card-sheet"
        >
          <DialogHeader>
            <DialogTitle>{t('chat.standingRules.title')}</DialogTitle>
            <DialogDescription>{t('chat.standingRules.description')}</DialogDescription>
          </DialogHeader>
          <RuleSheetBody
            {...props}
            onCancel={() => setOpen(false)}
            onCreated={() => {
              setOpen(false)
              setCreated(true)
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}

function RuleSheetBody({
  toolName,
  toolCallId,
  recipients,
  sessionId,
  agentId,
  onCancel,
  onCreated
}: RuleFromCardSheetProps & { onCancel: () => void; onCreated: () => void }): React.JSX.Element {
  const { t } = useTranslation()
  const groupId = useId()

  const previewBody: StandingRulePreviewBody = { tool_name: toolName }
  if (recipients && recipients.length > 0) previewBody.recipients = [...recipients]
  if (sessionId != null) previewBody.session_id = sessionId
  if (agentId != null) previewBody.agent_id = agentId

  const previewQuery = useQuery({
    queryKey: ['standing-rule-preview', previewBody],
    queryFn: () => previewStandingRule(previewBody),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false
  })

  const [level, setLevel] = useState<StandingRuleLevel | null>(null)
  const [scopeChoice, setScopeChoice] = useState<string | null>(null)
  const [modeChoice, setModeChoice] = useState<RecipientMode | null>(null)

  const preview = previewQuery.data
  const actionClass = preview && isActionClass(preview.action_class) ? preview.action_class : null
  const levels = preview ? STANDING_RULE_LEVELS.filter((l) => preview.levels.includes(l)) : []
  const suggested = preview?.suggested_recipients ?? []

  const releasing = level !== null && isReleaseLevel(level)
  const settingsQuery = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: SETTINGS_STALE_MS,
    enabled: releasing,
    retry: false
  })

  const createMutation = useMutation({
    mutationFn: (body: StandingRuleCreateBody) => createStandingRule(body),
    onSuccess: onCreated
  })

  if (previewQuery.isPending) {
    return (
      <p role="status" className="text-aux text-ink-fg-2">
        {t('chat.standingRules.loading')}
      </p>
    )
  }
  if (previewQuery.isError) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-aux text-fail">
          {t('chat.standingRules.previewFailed')}
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t('chat.standingRules.cancel')}
          </Button>
          <Button type="button" variant="secondary" onClick={() => void previewQuery.refetch()}>
            {t('common.reload')}
          </Button>
        </DialogFooter>
      </div>
    )
  }
  if (actionClass === null || levels.length === 0) {
    return (
      <div className="space-y-3">
        <p data-testid="rule-from-card-not-applicable" className="text-aux text-ink-fg-2">
          {t('chat.standingRules.notApplicable')}
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t('chat.standingRules.cancel')}
          </Button>
        </DialogFooter>
      </div>
    )
  }

  const mailClass = isMailClass(actionClass)
  const hasList = mailClass && suggested.length > 0
  // 放行档只接受全局范围（契约 4.5）；收紧档用预览给的全部范围。
  const scopes = (preview?.scopes ?? []).filter(
    (s) => isScopeKind(s.scope_kind) && (!releasing || s.scope_kind === 'global')
  )
  const scope = scopes.find((s) => scopeKey(s) === scopeChoice) ?? scopes[0] ?? null
  // 「通常不问」必须限定收件人；有清单时默认限定，没有清单才不限。
  const mode: RecipientMode =
    level === 'allow_if' ? 'list' : (modeChoice ?? (hasList ? 'list' : 'all'))
  const listMode = mode === 'list' && hasList
  const blockedNoList = level === 'allow_if' && !hasList
  const waitSeconds = settingsQuery.data?.rule_send_window_seconds ?? null
  const sentence =
    level === null
      ? ''
      : ruleSentence(t, {
          actionClass,
          level,
          recipientMode: listMode ? 'list' : 'all',
          recipientCount: suggested.length,
          waitSeconds
        })
  const floors = releasing ? floorLabels(t, preview?.floors ?? []) : []
  const canCreate = level !== null && scope !== null && !blockedNoList && sentence !== ''

  const onCreate = (): void => {
    if (level === null || scope === null || !isScopeKind(scope.scope_kind)) return
    createMutation.mutate({
      action_class: actionClass,
      level,
      scope_kind: scope.scope_kind,
      scope_matter_id: scope.scope_matter_id,
      scope_agent_id: scope.scope_agent_id,
      recipients: listMode ? suggested : null,
      created_via: 'approval_card',
      created_ref: toolCallId
    })
  }

  const code = errorCodeOf(createMutation.error)
  const errorKey = !createMutation.isError
    ? null
    : (KNOWN_CREATE_ERRORS.find((known) => known === code) ?? 'generic')

  return (
    <div className="space-y-3">
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-aux font-medium text-ink-fg-2">
          {t('chat.standingRules.levelLabel')}
        </legend>
        <RadioGroup
          aria-label={t('chat.standingRules.levelLabel')}
          value={level ?? ''}
          onValueChange={(next) => {
            setLevel(STANDING_RULE_LEVELS.find((l) => l === next) ?? null)
            createMutation.reset()
          }}
        >
          {levels.map((l) => (
            <label key={l} className="flex cursor-pointer items-center gap-2 text-aux text-ink-fg">
              <RadioGroupItem value={l} id={`${groupId}-level-${l}`} />
              <span>{t(`chat.standingRules.level.${l}`)}</span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      {scopes.length > 1 && (
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-aux font-medium text-ink-fg-2">
            {t('chat.standingRules.scopeLabel')}
          </legend>
          <RadioGroup
            aria-label={t('chat.standingRules.scopeLabel')}
            value={scope ? scopeKey(scope) : ''}
            onValueChange={setScopeChoice}
          >
            {scopes.map((s) => (
              <label
                key={scopeKey(s)}
                className="flex cursor-pointer items-center gap-2 text-aux text-ink-fg"
              >
                <RadioGroupItem value={scopeKey(s)} />
                <span>{t(`chat.standingRules.scope.${s.scope_kind}`)}</span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
      )}

      {hasList && level !== 'allow_if' && (
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-aux font-medium text-ink-fg-2">
            {t('chat.standingRules.recipientsLabel')}
          </legend>
          <RadioGroup
            aria-label={t('chat.standingRules.recipientsLabel')}
            value={mode}
            onValueChange={(next) => setModeChoice(next === 'all' ? 'all' : 'list')}
          >
            {(['list', 'all'] as const).map((m) => (
              <label
                key={m}
                className="flex cursor-pointer items-center gap-2 text-aux text-ink-fg"
              >
                <RadioGroupItem value={m} />
                <span>{t(`chat.standingRules.recipientMode.${m}`)}</span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
      )}

      {blockedNoList && (
        <p role="alert" className="text-aux text-warn">
          {t('chat.standingRules.needsRecipients')}
        </p>
      )}

      {sentence !== '' && (
        <section
          aria-label={t('chat.standingRules.sentenceLabel')}
          data-testid="rule-from-card-sentence"
          className="space-y-1.5 rounded-md border border-ink-border-soft bg-ink-1/60 px-2.5 py-2 text-aux text-ink-fg-1"
        >
          <p>{sentence}</p>
          {listMode && (
            <ul
              aria-label={t('chat.standingRules.addressList')}
              className="space-y-0.5 font-mono text-meta"
            >
              {suggested.map((address) => (
                <li key={address} className="break-all">
                  {address}
                </li>
              ))}
            </ul>
          )}
          {level === 'ask' && <p>{t('chat.standingRules.askNote')}</p>}
          {floors.length > 0 && (
            <div>
              <p>{t('chat.standingRules.floorsLead')}</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {floors.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {errorKey !== null && (
        <p role="alert" data-testid="rule-from-card-error" className="text-aux text-fail">
          {t(`chat.standingRules.error.${errorKey}`)}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('chat.standingRules.cancel')}
        </Button>
        <Button
          type="button"
          disabled={!canCreate}
          pending={createMutation.isPending}
          pendingLabel={t('chat.standingRules.creating')}
          onClick={onCreate}
        >
          {t('chat.standingRules.create')}
        </Button>
      </DialogFooter>
    </div>
  )
}
