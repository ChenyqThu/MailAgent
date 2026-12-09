import { isSuggestFollowupsPart } from '@shared/assistant/followups'
import { PLAN_UPDATE_TOOL_NAME } from '@shared/assistant/plan'
import {
  deriveToolPhase,
  isToolCancelled,
  isToolDenied,
  partAwaitsApproval
} from '@shared/assistant/runtime/toolPhase'
import type { TurnStagePart } from '@shared/assistant/runtime/useTurnStage'
import { componentRegistry } from '../ComponentRegistry'

function isComputerUseAttentionPart(part: TurnStagePart): boolean {
  if (partAwaitsApproval(part)) return true
  if (deriveToolPhase(part) === 'error') return true
  if (isToolDenied(part) || isToolCancelled(part)) return true
  const result = part.result
  if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
    const status = (result as { status?: unknown }).status
    if (status === 'awaiting_confirmation' || status === 'scope_violation') return true
  }
  return false
}

/** Canonical set of tool names that render dedicated rich A2UI / action cards (never folded into
 *  a silent process timeline so interactive write receipts, drafts, and plans remain prominent). */
export const RICH_CARD_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(componentRegistry.byName),
  PLAN_UPDATE_TOOL_NAME
])

export type AssistantPartSegment =
  | { readonly kind: 'single'; readonly index: number }
  | {
      readonly kind: 'process'
      readonly key: string
      readonly foldableIndices: readonly number[]
      readonly hasFollowingContent: boolean
    }

/** Structural parts that produce no independent content bubble and can sit between foldable
 *  reasoning/read steps inside a single agentic phase. */
export function isTransparentBridgePart(part: TurnStagePart): boolean {
  if (part.type === 'step-start') return true
  if (part.type === 'data' || part.type.startsWith('data-')) return true
  if (part.type === 'text') {
    return typeof part.text !== 'string' || part.text.trim().length === 0
  }
  return false
}

const PRE_TOOL_NARRATION_MAX_CHARS = 140
const MARKDOWN_HEADING_RE = /(?:^|\n)\s*#{1,6}\s/
const GFM_TABLE_RE = /\|.*\|[\r\n]+\s*\|?[\s:-]+\|/

function findLastPlanUpdateIndex(parts: readonly TurnStagePart[]): number {
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i]
    if (part?.type === 'tool-call' && part.toolName === PLAN_UPDATE_TOOL_NAME) {
      return i
    }
  }
  return -1
}

/** True if this part belongs inside a unified pre-answer process timeline. Never folds visible
 *  errors, pending approvals, or registered A2UI write/artifact/latest plan cards. Earlier
 *  superseded `plan_update` calls fold cleanly into the timeline so only the latest stays live. */
export function isFoldableProcessPart(
  part: TurnStagePart,
  richCardNames: ReadonlySet<string> = RICH_CARD_TOOL_NAMES,
  index?: number,
  lastPlanUpdateIndex?: number
): boolean {
  if (part.type === 'reasoning') {
    const hasText = typeof part.text === 'string' && part.text.trim().length > 0
    return hasText || part.status?.type === 'running'
  }
  if (part.type === 'tool-call') {
    if (isSuggestFollowupsPart(part)) return false
    const toolName = part.toolName ?? ''
    if (toolName === 'computer_use_run') {
      return !isComputerUseAttentionPart(part)
    }
    if (
      toolName === PLAN_UPDATE_TOOL_NAME &&
      index !== undefined &&
      lastPlanUpdateIndex !== undefined &&
      index < lastPlanUpdateIndex
    ) {
      return !partAwaitsApproval(part) && deriveToolPhase(part) !== 'error'
    }
    if (richCardNames.has(toolName)) return false
    if (partAwaitsApproval(part)) return false
    if (deriveToolPhase(part) === 'error') return false
    return true
  }
  return false
}

/** True when a brief, unstructured text part (<= 140 chars, no code fence / heading / table)
 *  immediately precedes a foldable process step (past any transparent bridges), so transitional
 *  narration stays inside the process timeline instead of splitting it into fragments. */
export function isShortPreToolNarration(
  parts: readonly TurnStagePart[],
  index: number,
  richCardNames: ReadonlySet<string> = RICH_CARD_TOOL_NAMES,
  lastPlanUpdateIndex: number = findLastPlanUpdateIndex(parts)
): boolean {
  const part = parts[index]
  if (!part || part.type !== 'text' || typeof part.text !== 'string') return false
  const trimmed = part.text.trim()
  if (trimmed.length === 0 || trimmed.length > PRE_TOOL_NARRATION_MAX_CHARS) return false
  if (trimmed.includes('```') || trimmed.includes('~~~')) return false
  if (MARKDOWN_HEADING_RE.test(trimmed)) return false
  if (GFM_TABLE_RE.test(trimmed)) return false

  for (let k = index + 1; k < parts.length; k += 1) {
    const next = parts[k]
    if (!next) break
    if (isTransparentBridgePart(next)) continue
    return isFoldableProcessPart(next, richCardNames, k, lastPlanUpdateIndex)
  }
  return false
}

function isSubstantiveFollowupPart(part: TurnStagePart): boolean {
  return !isTransparentBridgePart(part) && !isSuggestFollowupsPart(part)
}

/**
 * Segment an assistant message's ordered parts into unified `process` timeline blocks and
 * top-level `single` parts (prose answers, rich A2UI cards, errors, approvals).
 */
export function segmentAssistantParts(
  parts: readonly TurnStagePart[],
  richCardNames: ReadonlySet<string> = RICH_CARD_TOOL_NAMES
): AssistantPartSegment[] {
  const lastPlanUpdateIndex = findLastPlanUpdateIndex(parts)
  const segments: AssistantPartSegment[] = []
  let i = 0

  while (i < parts.length) {
    const part = parts[i]
    const canStart =
      part !== undefined &&
      (isFoldableProcessPart(part, richCardNames, i, lastPlanUpdateIndex) ||
        isShortPreToolNarration(parts, i, richCardNames, lastPlanUpdateIndex))
    if (!canStart) {
      segments.push({ kind: 'single', index: i })
      i += 1
      continue
    }

    const foldableIndices: number[] = [i]
    let lastFoldable = i
    let j = i + 1

    while (j < parts.length) {
      const next = parts[j]
      if (!next) break
      if (
        isFoldableProcessPart(next, richCardNames, j, lastPlanUpdateIndex) ||
        isShortPreToolNarration(parts, j, richCardNames, lastPlanUpdateIndex)
      ) {
        foldableIndices.push(j)
        lastFoldable = j
        j += 1
        continue
      }
      if (isTransparentBridgePart(next)) {
        j += 1
        continue
      }
      break
    }

    let hasFollowingContent = false
    for (let k = lastFoldable + 1; k < parts.length; k += 1) {
      const after = parts[k]
      if (after && isSubstantiveFollowupPart(after)) {
        hasFollowingContent = true
        break
      }
    }

    const hasProcessStep = foldableIndices.some((idx) => {
      const candidate = parts[idx]
      return candidate?.type === 'tool-call' || candidate?.type === 'reasoning'
    })
    const firstPart = parts[foldableIndices[0]!]
    const shouldGroup =
      hasProcessStep &&
      (foldableIndices.length >= 2 ||
        (foldableIndices.length === 1 && firstPart?.type === 'tool-call' && hasFollowingContent))

    if (shouldGroup) {
      segments.push({
        kind: 'process',
        key: `process-${foldableIndices[0]}`,
        foldableIndices,
        hasFollowingContent
      })
      i = lastFoldable + 1
    } else {
      segments.push({ kind: 'single', index: i })
      i += 1
    }
  }

  return segments
}
