import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import { openExternal } from '@shared/components/connectors/consoleShared'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { artifactWorkspaceId } from '../../inspector/deriveSessionWorkspace'
import { useSessionInspector } from '../../inspector/inspectorContext'
import { ChatNotice } from '../../components/ChatNotice'
import { ApprovalActions, CardDetails, CardFrame, CardParams, CardText, TerminalBanner } from '../_cardShell'
import { CARD_BUTTON, deriveCardPhase, describeToolError } from '../_cardShell.lib'
import { readArtifactWriteInput, readArtifactWriteOutput } from './artifactWriteCard.lib'

export function ArtifactWriteCard(props: ToolCallMessagePartProps): React.JSX.Element {
  const { toolCallId, toolName, args, argsText, result, respondToApproval } = props
  const { t } = useTranslation()
  const inspector = useSessionInspector()
  const phase = deriveCardPhase(props)
  const isPublishTool = toolName === 'artifact_publish_bundle'
  const input = readArtifactWriteInput(args, argsText)
  const output = phase === 'done' ? readArtifactWriteOutput(result) : null
  const lintFailed = phase === 'done' && output?.ok === false
  const framePhase = lintFailed ? 'error' : phase

  const displayTitle =
    output?.title ??
    input.title ??
    input.slug ??
    t(isPublishTool ? 'chat.artifactWriteCard.publishTitle' : 'chat.artifactWriteCard.title')
  const displayType = output?.artifactType ?? input.artifactType
  const displaySlug = output?.slug ?? input.slug
  const displayPath = output?.path
  const displayVersion = output?.version ?? input.version
  const displayVisibility = input.visibility
  const reviewUrl = output?.reviewUrl ?? output?.shareUrl
  const facts = [
    displayType ? t(`chat.inspector.artifactTypes.${displayType}`) : null,
    displayVersion != null ? `v${displayVersion}` : null,
    isPublishTool ? displayVisibility : null,
    output?.fileCount && output.fileCount > 1
      ? t('chat.artifactWriteCard.fileCount', { count: output.fileCount })
      : null,
    output?.buildMs != null ? `${output.buildMs} ms` : null,
    displaySlug
  ].filter((fact): fact is string => Boolean(fact))
  const failure = phase === 'error' ? describeToolError(result, t) : null

  const onApprove = (): Promise<void> => respondToApproval({ approved: true })
  const onReject = (reason?: string): Promise<void> =>
    respondToApproval({ approved: false, reason })

  const handleOpenPreview = (): void => {
    if (!inspector) return
    inspector.openArtifactPreview(artifactWorkspaceId(displaySlug, toolCallId))
  }

  return (
    <CardFrame
      title={displayTitle}
      phase={framePhase}
    >
      <div className="flex flex-col gap-1.5">
        {facts.length > 0 ? (
          <div className="break-words text-aux tabular-nums text-ink-fg-2">{facts.join(' · ')}</div>
        ) : null}

        {displayPath ? (
          <CardParams
            items={[
              {
                id: 'path',
                label: t('chat.artifactWriteCard.pathLabel'),
                value: displayPath,
                mono: true
              }
            ]}
          />
        ) : null}

        {input.changeNote ? (
          <div className="text-aux text-ink-fg-2">{input.changeNote}</div>
        ) : null}

        {lintFailed && output && output.issues.length > 0 ? (
          <ChatNotice tone="fail" className="mt-1">
            {t('chat.artifactWriteCard.lintTitle')}
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-fg-2">
              {output.issues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          </ChatNotice>
        ) : null}

        {!lintFailed && output && output.warnings.length > 0 ? (
          <ChatNotice tone="warn" className="mt-1">
            {t('chat.artifactWriteCard.warningsTitle')}
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-fg-2">
              {output.warnings.map((warn, idx) => (
                <li key={idx}>{warn}</li>
              ))}
            </ul>
          </ChatNotice>
        ) : null}

        {failure ? (
          <div className="flex items-start gap-1">
            <div className="min-w-0 flex-1 text-aux text-fail">{failure.message}</div>
            {failure.details !== '' ? <CopyDetailsButton details={failure.details} /> : null}
          </div>
        ) : null}

        {phase === 'pending' && (input.html || input.code) ? (
          <CardDetails
            label={t(
              input.code
                ? 'chat.artifactWriteCard.codeSourceLabel'
                : 'chat.artifactWriteCard.htmlSourceLabel'
            )}
          >
            <CardText mono className="mt-1">
              {input.code ?? input.html}
            </CardText>
          </CardDetails>
        ) : null}

        {phase === 'done' && !lintFailed && (inspector !== null || reviewUrl !== null) ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {inspector !== null ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleOpenPreview}
                aria-label={t('chat.artifactWriteCard.openPreview')}
                className={CARD_BUTTON}
              >
                {t('chat.artifactWriteCard.preview')}
              </Button>
            ) : null}
            {reviewUrl ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openExternal(reviewUrl)}
                className={CARD_BUTTON}
              >
                {t('chat.inspector.cloud.openReview')}
              </Button>
            ) : null}
          </div>
        ) : null}

        <ApprovalActions onApprove={onApprove} onReject={onReject} rejectReason />
        {phase === 'rejected' || phase === 'expired' ? <TerminalBanner phase={phase} reason={props.approval?.reason} /> : null}
      </div>
    </CardFrame>
  )
}
