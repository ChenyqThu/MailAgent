import { useTranslation } from 'react-i18next'
import { Paperclip } from 'lucide-react'

import { Chip } from '@shared/components/ui/Chip'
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
    <Chip leading={<Paperclip strokeWidth={2} />}>
      {fileQ.data?.filename ?? t(`chat.teamsSendApproval.attachmentId.${source.kind}`, { id: source.id })}
      {typeof size === 'number' && (
        <span className="ml-1.5 text-ink-fg-3">{formatBytesShort(size)}</span>
      )}
    </Chip>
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
