// Source part renderer for the assistant-ui MessagePrimitive.Parts `Source` slot. AI SDK emits
// source-url / source-document parts (web-search-style tools). Parts render as inline siblings, so
// consecutive sources flow as one wrapping line of text links; the first one carries the label.
// The raw part's field shape varies by source type, so url/title are read DEFENSIVELY and nothing
// renders without a url.

import { useAuiState, type SourceMessagePartComponent } from '@assistant-ui/react'
import { useTranslation } from 'react-i18next'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'

/** Best-effort hostname (sans leading www.) for an untitled source; undefined on an unparseable URL. */
function safeHost(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return undefined
  }
}

export const SourcePart: SourceMessagePartComponent = (part) => {
  const { t } = useTranslation()
  const first = useAuiState((s) => {
    const parts = s.message.parts
    const index = parts.findIndex((p) => p.type === 'source' && p.id === part.id)
    return parts[index - 1]?.type !== 'source'
  })
  // SourceMessagePart fields vary by source type (url vs document); read url/title defensively.
  const p = part as { url?: unknown; title?: unknown }
  const url = typeof p.url === 'string' && p.url.length > 0 ? p.url : undefined
  if (!url) return null
  const title = typeof p.title === 'string' && p.title.length > 0 ? p.title : undefined
  return (
    <span
      className={cn(
        'mr-3 text-aux text-ink-fg-3 [overflow-wrap:anywhere]',
        first && "before:block before:h-2 before:content-['']"
      )}
    >
      {first && t('chat.sources.label')}
      <HoverTip asChild multiline text={url}>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="text-ink-fg-1 no-underline underline-offset-2 transition-colors duration-fast hover:text-ink-fg hover:underline"
        >
          {title ?? safeHost(url) ?? url}
        </a>
      </HoverTip>
    </span>
  )
}
