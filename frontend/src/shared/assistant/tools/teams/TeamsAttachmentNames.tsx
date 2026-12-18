import { useTranslation } from 'react-i18next'
import { Paperclip } from 'lucide-react'

import type { LibraryFileRef } from '@shared/components/library/fileMeta'
import { useLibraryFileQuery } from '@shared/components/library/hooks'
import { formatBytesShort } from '@shared/components/teams/teamsMessageHelpers'

import type { TeamsAttachmentSource } from '../a2ui'

function AttachmentName({ source }: { source: TeamsAttachmentSource }): React.JSX.Element {
  const { t } = useTranslation()
  const ref: LibraryFileRef =
    source.kind === 'library' ? { id: source.id } : { attachmentId: source.id }
  const fileQ = useLibraryFileQuery(ref)
  const size = fileQ.data?.size_bytes
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded bg-ink-3 px-1.5 py-0.5 text-aux text-ink-fg-1">
      <Paperclip size={11} className="shrink-0 text-ink-fg-3" aria-hidden="true" />
      <span className="truncate">
        {fileQ.data?.filename ?? t(`chat.teamsSendApproval.attachmentId.${source.kind}`, { id: source.id })}
      </span>
      {typeof size === 'number' && (
        <span className="shrink-0 text-micro text-ink-fg-3">{formatBytesShort(size)}</span>
      )}
    </span>
  )
}

/** The files a Teams tool call will attach, by name. */
export function TeamsAttachmentNames({
  sources
}: {
  sources: readonly TeamsAttachmentSource[]
}): React.JSX.Element {
  return (
    <span data-testid="teams-card-attachments" className="inline-flex max-w-full flex-wrap gap-1">
      {sources.map((source) => (
        <AttachmentName key={`${source.kind}:${source.id}`} source={source} />
      ))}
    </span>
  )
}
