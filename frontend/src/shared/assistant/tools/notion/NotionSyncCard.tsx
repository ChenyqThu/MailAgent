// chat-panel P4 Phase 04a — NotionSyncCard (email_resync, preview tier).
//
// The rich card for re-writing an email to Notion from the local SQLite SSoT. preview tier =
// approve / reject only (no editable fields). While pending it shows the target email + a
// short explanation; once it runs it shows the old → new Notion page id and the action taken
// (created / updated). Renders from the SHARED a2ui mapper so card + audit can't diverge.

import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import { buildToolA2UIPayload, type NotionSyncCardProps } from '../a2ui'
import { EmailActionTarget } from '../generic/EmailActionTarget'
import { ApprovalActions, CardFrame, TerminalBanner, ToolRunFailure } from '../_cardShell'
import { deriveCardPhase } from '../_cardShell.lib'

function propsOf(args: unknown, result: unknown): NotionSyncCardProps {
  const payload = buildToolA2UIPayload('email_resync', { args, result })
  return (payload?.props ?? { internalId: -1 }) as unknown as NotionSyncCardProps
}

export function NotionSyncCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { args, result, respondToApproval } = props
  const { t } = useTranslation()
  const phase = deriveCardPhase(props)
  const data = propsOf(args, result)
  const title = t('mailToolCard.notionWrite.title')
  const internalId = data.internalId >= 0 ? data.internalId : null

  return (
    <CardFrame icon={<RefreshCw size={13} strokeWidth={2} />} title={title} phase={phase}>
      {phase === 'pending' ? (
        <>
          <div className="text-aux text-ink-fg">{t('mailToolCard.notionWrite.pendingHint')}</div>
          <EmailActionTarget internalId={internalId} />
          <div className="mt-1 text-aux text-ink-fg-2">
            {t('mailToolCard.notionWrite.pendingDetail')}
          </div>
          <ApprovalActions
            onApprove={() => respondToApproval({ approved: true })}
            onReject={(reason) => respondToApproval({ approved: false, reason })}
            approveLabel={t('mailToolCard.notionWrite.approve')}
            rejectReason
          />
        </>
      ) : phase === 'done' ? (
        <div className="space-y-1">
          <div className="text-aux text-ink-fg">
            {data.action === 'recreated'
              ? t('mailToolCard.notionWrite.recreated')
              : data.action === 'updated'
                ? t('mailToolCard.notionWrite.updated')
                : t('mailToolCard.notionWrite.unchanged')}
          </div>
          <PageMapping oldId={data.oldPageId} newId={data.newPageId} />
        </div>
      ) : phase === 'error' ? (
        <ToolRunFailure
          title={t('mailToolCard.notionWrite.error')}
          action={title}
          result={result}
        />
      ) : (
        <>
          <EmailActionTarget internalId={internalId} />
          <TerminalBanner phase={phase} />
        </>
      )}
    </CardFrame>
  )
}

function PageMapping({
  oldId,
  newId
}: {
  oldId?: string | null
  newId?: string | null
}): React.JSX.Element | null {
  const { t } = useTranslation()
  const monoCls = useCjkMonoSwap('text-meta font-mono')
  if (!oldId && !newId) return null
  return (
    <div className={cn(monoCls, 'text-ink-fg-2')}>
      {oldId
        ? t('mailToolCard.notionWrite.oldPage', { id: oldId.slice(0, 8) })
        : t('mailToolCard.notionWrite.noOldPage')}
      {' → '}
      {newId
        ? t('mailToolCard.notionWrite.newPage', { id: newId.slice(0, 8) })
        : t('mailToolCard.notionWrite.noNewPage')}
    </div>
  )
}
