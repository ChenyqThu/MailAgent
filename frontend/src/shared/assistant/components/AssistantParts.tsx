import { useMemo } from 'react'
import { MessagePrimitive, useAuiState, type TextMessagePartProps } from '@assistant-ui/react'

import { partAwaitsApproval } from '@shared/assistant/runtime/toolPhase'
import type { TurnStagePart } from '@shared/assistant/runtime/useTurnStage'
import { ApprovalDeck } from '@shared/assistant/tools/generic/ApprovalDeck'
import {
  segmentAssistantParts,
  type AssistantPartSegment
} from '@shared/assistant/tools/generic/turnProcessSegments'
import { TurnProcessGroup } from '@shared/assistant/tools/generic/TurnProcessGroup'

function DefaultPlainText({ text }: TextMessagePartProps): React.JSX.Element {
  return <p style={{ whiteSpace: 'pre-line' }}>{text}</p>
}

type RenderSegment =
  | AssistantPartSegment
  | {
      readonly kind: 'approval-deck'
      readonly key: string
      readonly indices: readonly number[]
    }

function isPendingApprovalSegment(
  seg: AssistantPartSegment | undefined,
  parts: readonly TurnStagePart[]
): seg is { readonly kind: 'single'; readonly index: number } {
  if (!seg || seg.kind !== 'single') return false
  const part = parts[seg.index]
  return part !== undefined && part.type === 'tool-call' && partAwaitsApproval(part)
}

function groupContiguousApprovals(
  segments: readonly AssistantPartSegment[],
  parts: readonly TurnStagePart[]
): RenderSegment[] {
  const grouped: RenderSegment[] = []
  let decks = 0
  let i = 0
  while (i < segments.length) {
    const seg = segments[i]
    if (!seg) break
    if (isPendingApprovalSegment(seg, parts)) {
      const indices: number[] = [seg.index]
      let j = i + 1
      while (j < segments.length) {
        const nextSeg = segments[j]
        if (!isPendingApprovalSegment(nextSeg, parts)) break
        indices.push(nextSeg.index)
        j += 1
      }
      if (indices.length >= 2) {
        grouped.push({
          kind: 'approval-deck',
          // 按牌堆在这条消息里排第几取 key。用第一张的片段序号时，第一张一结束 key 就变，
          // 整副牌堆重挂，正在看的位置被丢掉。
          key: `approval-deck-${decks++}`,
          indices
        })
      } else {
        grouped.push(seg)
      }
      i = j
      continue
    }
    grouped.push(seg)
    i += 1
  }
  return grouped
}

export interface AssistantPartsProps {
  readonly components: React.ComponentProps<typeof MessagePrimitive.Parts>['components']
}

/**
 * Drop-in wrapper over `MessagePrimitive.Parts` that groups contiguous pre-answer reasoning +
 * read/search tool calls into `TurnProcessGroup` timelines and contiguous pending approvals
 * (`>= 2`) into a stacked `ApprovalDeck` while delegating simple turns straight to
 * `MessagePrimitive.Parts`.
 */
export function AssistantParts({ components }: AssistantPartsProps): React.JSX.Element {
  const parts = useAuiState((s) => s.message.parts) as readonly TurnStagePart[]

  const segments = useMemo(
    () => groupContiguousApprovals(segmentAssistantParts(parts), parts),
    [parts]
  )
  const hasProcessGroup = useMemo(
    () => segments.some((seg) => seg.kind === 'process'),
    [segments]
  )
  const hasApprovalDeck = useMemo(
    () => segments.some((seg) => seg.kind === 'approval-deck'),
    [segments]
  )

  const effectiveComponents = useMemo(() => {
    if (!components) return { Text: DefaultPlainText }
    if ('ChainOfThought' in components && components.ChainOfThought !== undefined) {
      return components
    }
    return components.Text ? components : { ...components, Text: DefaultPlainText }
  }, [components])

  if (parts.length === 0 || (!hasProcessGroup && !hasApprovalDeck)) {
    return <MessagePrimitive.Parts components={components} />
  }

  return (
    <>
      {segments.map((seg) =>
        seg.kind === 'process' ? (
          <TurnProcessGroup
            key={seg.key}
            foldableIndices={seg.foldableIndices}
            hasFollowingContent={seg.hasFollowingContent}
            partComponents={effectiveComponents}
          />
        ) : seg.kind === 'approval-deck' ? (
          <ApprovalDeck
            key={seg.key}
            indices={seg.indices}
            partComponents={effectiveComponents}
          />
        ) : (
          <MessagePrimitive.PartByIndex
            key={`part-${seg.index}`}
            index={seg.index}
            components={effectiveComponents}
          />
        )
      )}
    </>
  )
}
