import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import { ChatNotice } from '../../components/ChatNotice'
import { approvalValueText } from '../../approvalFields'
import {
  ApprovalActions,
  CardFrame,
  CardParams,
  TerminalBanner,
  ToolRunFailure,
  type CardParam
} from '../_cardShell'
import { CARD_BUTTON, deriveCardPhase } from '../_cardShell.lib'
import { Button } from '@shared/components/ui/button'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatList } from '@shared/lib/formatList'
import { resolveApiBaseUrl } from '@shared/hooks/useLlmModels'

interface DraftFacts {
  name: string
  files: Array<{ path: string; bytes: number }>
  validation: {
    package_hash?: string | null
    scripts?: Record<string, unknown>
    tests?: Record<string, boolean>
  } | null
  replacesInstalled?: boolean
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function factRows(facts: DraftFacts, enabled: boolean, t: TFunction, locale: string): CardParam[] {
  const hash = facts.validation?.package_hash
  const scripts = Object.entries(facts.validation?.scripts ?? {})
  const tests = Object.entries(facts.validation?.tests ?? {})
  return [
    {
      id: 'name',
      label: t('chat.skillPublishCard.name'),
      value: hash
        ? `${facts.name} · ${t('chat.skillPublishCard.checksum', { hash: hash.slice(0, 8) })}`
        : facts.name
    },
    {
      id: 'files',
      label: t('chat.skillPublishCard.filesLabel'),
      value: (
        <>
          {t('chat.skillPublishCard.files', { count: facts.files.length })}
          <div className="break-all font-mono text-ink-fg-2">
            {facts.files.map((file) => file.path).join('  ')}
          </div>
        </>
      )
    },
    ...(scripts.length > 0
      ? [
          {
            id: 'scripts',
            label: t('chat.approvalField.scripts'),
            value: scripts.map(([path, note]) => (
              <div key={path}>
                <span className="break-all font-mono">{path}</span>
                <div className="text-ink-fg-2">{approvalValueText('script', note, t, locale)}</div>
              </div>
            ))
          }
        ]
      : []),
    ...(tests.length > 0
      ? [
          {
            id: 'tests',
            label: t('chat.skillPublishCard.tests'),
            value: formatList(
              tests.map(([kind, present]) => {
                const name = enumLabel(t, 'chat.skillPublishCard.testKind', kind, { onUnknown: 'raw' }).text
                return present ? name : t('chat.skillPublishCard.testMissing', { name })
              }),
              locale,
              'unit'
            )
          }
        ]
      : []),
    {
      id: 'enabled',
      label: t('chat.approvalField.enabled'),
      value: t(enabled ? 'chat.skillPublishCard.enabledYes' : 'chat.skillPublishCard.enabledNo')
    }
  ]
}

export function SkillPublishCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const phase = deriveCardPhase(props)
  const input = asRecord(props.args)
  const draftId = typeof input.draftId === 'string' ? input.draftId : ''
  const enabled = input.enabled !== false
  const [facts, setFacts] = useState<DraftFacts | null>(null)
  const [factsError, setFactsError] = useState(false)

  useEffect(() => {
    if (phase !== 'pending' || !draftId) return
    let cancelled = false
    fetch(`${resolveApiBaseUrl()}/agent/skills/drafts/${encodeURIComponent(draftId)}`, {
      credentials: 'include'
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status))
        const payload = (await response.json()) as { status?: string; data?: DraftFacts }
        if (payload.status !== 'success' || !payload.data) throw new Error('bad envelope')
        if (!cancelled) setFacts(payload.data)
      })
      .catch(() => {
        if (!cancelled) setFactsError(true)
      })
    return () => {
      cancelled = true
    }
  }, [draftId, phase])

  return (
    <CardFrame title={t('chat.skillPublishCard.title')} phase={phase}>
      {phase === 'pending' ? (
        factsError || !draftId ? (
          <div className="space-y-2">
            <div className="text-aux text-fail">{t('chat.skillPublishCard.factsError')}</div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => props.respondToApproval({ approved: false })}
              className={CARD_BUTTON}
            >
              {t('chat.approvalShell.reject')}
            </Button>
          </div>
        ) : facts ? (
          <>
            <CardParams items={factRows(facts, enabled, t, i18n.language)} />
            {facts.replacesInstalled ? (
              <ChatNotice tone="warn" className="mt-2">
                {t('chat.skillPublishCard.replaceWarning')}
              </ChatNotice>
            ) : null}
            <ApprovalActions
              onApprove={() => props.respondToApproval({ approved: true })}
              onReject={(reason) => props.respondToApproval({ approved: false, reason })}
              approveLabel={t('chat.skillPublishCard.approve')}
              rejectReason
            />
          </>
        ) : (
          <div className="text-aux text-ink-fg-2">{t('chat.skillPublishCard.loading')}</div>
        )
      ) : phase === 'done' ? (
        <div className="text-aux text-ink-fg-2">{t('chat.skillPublishCard.published')}</div>
      ) : phase === 'error' ? (
        <ToolRunFailure
          title={t('chat.skillPublishCard.error')}
          action={t('chat.skillPublishCard.title')}
          result={props.result}
        />
      ) : (
        <TerminalBanner phase={phase} reason={props.approval?.reason} />
      )}
    </CardFrame>
  )
}
