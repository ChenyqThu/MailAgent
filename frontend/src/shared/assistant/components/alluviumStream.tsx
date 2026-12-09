/* eslint-disable react-refresh/only-export-components -- Alluvium streaming engine co-locates pure block/ledger helpers with AlluviumPhraseSpan and markdown component wrappers */

import {
  Fragment,
  cloneElement,
  createElement,
  isValidElement,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type ComponentType,
  type JSX,
  type ReactElement,
  type ReactNode
} from 'react'
import type { Components, ExtraProps } from 'streamdown'

import { cn } from '@shared/lib/cn'

export const ALLUVIUM_WINDOW_COALESCE_MS = 90
export const ALLUVIUM_FADE_DURATION_MS = 380
export const ALLUVIUM_VELOCITY_BURST_CHARS = 160
export const ALLUVIUM_VELOCITY_BURST_WINDOW_MS = 60

const ALLUVIUM_FADE_EASING = 'cubic-bezier(0.165, 0.84, 0.44, 1)'
const MIN_REMAINING_ANIMATION_MS = 16

const OPEN_FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/
const CLOSE_FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/
const TABLE_SEPARATOR_RE = /^\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?$/

export interface SplitStreamingMarkdownResult {
  settledBlocks: string[]
  activeBlock: string
}

interface RawLine {
  content: string
  start: number
  end: number
  hasNewline: boolean
}

function scanLines(text: string): RawLine[] {
  const lines: RawLine[] = []
  let pos = 0
  const len = text.length
  while (pos < len) {
    const nl = text.indexOf('\n', pos)
    if (nl === -1) {
      lines.push({ content: text.slice(pos), start: pos, end: len, hasNewline: false })
      break
    }
    const end = nl > pos && text[nl - 1] === '\r' ? nl - 1 : nl
    lines.push({ content: text.slice(pos, end), start: pos, end, hasNewline: true })
    pos = nl + 1
  }
  return lines
}

function countDisplayMathDelimiters(line: string): number {
  let count = 0
  for (let i = 0; i < line.length - 1; i += 1) {
    if (line[i] === '\\') {
      i += 1
      continue
    }
    if (line[i] === '$' && line[i + 1] === '$') {
      count += 1
      i += 1
    }
  }
  return count
}

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim()
  if (trimmed.length === 0) return false
  if (trimmed.startsWith('|') && trimmed.includes('|', 1)) return true
  return TABLE_SEPARATOR_RE.test(trimmed)
}

/**
 * Splits streaming Markdown into immutable completed prefix blocks (`settledBlocks`)
 * and the single trailing block still receiving tokens (`activeBlock`).
 *
 * Splits ONLY at blank-line boundaries (`\n\n+`) outside open code fences,
 * open `$$` display math blocks, and contiguous GFM tables.
 */
export function splitStreamingMarkdownBlocks(text: string): SplitStreamingMarkdownResult {
  if (text.length === 0) {
    return { settledBlocks: [], activeBlock: '' }
  }

  const lines = scanLines(text)
  const settledBlocks: string[] = []

  let openFence: { char: string; len: number } | null = null
  let inDisplayMath = false
  let inTable = false
  let blockStart = -1
  let lastContentEnd = -1

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.content.trim()
    const isBlank = trimmed.length === 0

    // Inside an open code fence: only a matching closing fence can exit; blank lines never split.
    if (openFence !== null) {
      if (blockStart === -1) blockStart = line.start
      lastContentEnd = line.end
      const closeMatch = CLOSE_FENCE_RE.exec(line.content)
      if (closeMatch) {
        const fence = closeMatch[1]
        if (fence[0] === openFence.char && fence.length >= openFence.len) {
          openFence = null
        }
      }
      continue
    }

    // Inside open display math ($$): blank lines never split until closing $$.
    if (inDisplayMath) {
      if (blockStart === -1) blockStart = line.start
      lastContentEnd = line.end
      if (countDisplayMathDelimiters(line.content) % 2 === 1) {
        inDisplayMath = false
      }
      continue
    }

    // Blank line outside fences and display math: split boundary if it terminates a line (`\n\n`).
    if (isBlank) {
      if (line.hasNewline) {
        if (inTable) {
          // If another GFM table row follows across this blank line, keep the table intact.
          let nextNonBlank: RawLine | undefined
          for (let j = i + 1; j < lines.length; j += 1) {
            if (lines[j].content.trim().length > 0) {
              nextNonBlank = lines[j]
              break
            }
          }
          if (nextNonBlank && isTableRowLine(nextNonBlank.content)) {
            if (blockStart === -1) blockStart = line.start
            lastContentEnd = line.end
            continue
          }
          inTable = false
        }

        if (blockStart !== -1 && lastContentEnd > blockStart) {
          settledBlocks.push(text.slice(blockStart, lastContentEnd))
          blockStart = -1
          lastContentEnd = -1
        }
      } else if (blockStart !== -1) {
        lastContentEnd = line.end
      }
      continue
    }

    if (blockStart === -1) {
      blockStart = line.start
    }
    lastContentEnd = line.end

    // Check for opening code fence (backtick info strings cannot contain backticks per CommonMark).
    const openMatch = OPEN_FENCE_RE.exec(line.content)
    if (openMatch) {
      const fence = openMatch[1]
      const info = openMatch[2]
      if (fence[0] !== '`' || !info.includes('`')) {
        openFence = { char: fence[0], len: fence.length }
        inTable = false
        continue
      }
    }

    // Check for display math opening delimiter (`$$`, odd count on the line leaves block open).
    if (countDisplayMathDelimiters(line.content) % 2 === 1) {
      inDisplayMath = true
      inTable = false
      continue
    }

    // Track contiguous GFM table rows.
    inTable = isTableRowLine(line.content)
  }

  const activeBlock = blockStart !== -1 ? text.slice(blockStart) : ''
  return { settledBlocks, activeBlock }
}

interface AlluviumFadeWindow {
  id: number
  start: number
  end: number
  startedAt: number
  durationMs: number
}

interface AlluviumSlotState {
  settledLen: number
  lastLen: number
  lastSyncAt: number
  windows: AlluviumFadeWindow[]
}

export type AlluviumSegment =
  | { kind: 'plain'; text: string }
  | { kind: 'fade'; id: number; text: string; startedAt: number; durationMs: number }

/**
 * Imperative offset-ledger tracking per-slot settled prefixes and coalesced phrase fade windows.
 * Held once per streaming `TranslatedBody` instance so already-revealed text never restarts from opacity 0.
 */
export class AlluviumRevealLedger {
  static readonly WINDOW_COALESCE_MS = ALLUVIUM_WINDOW_COALESCE_MS
  static readonly FADE_DURATION_MS = ALLUVIUM_FADE_DURATION_MS
  static readonly VELOCITY_BURST_CHARS = ALLUVIUM_VELOCITY_BURST_CHARS
  static readonly VELOCITY_BURST_WINDOW_MS = ALLUVIUM_VELOCITY_BURST_WINDOW_MS

  private readonly slots = new Map<string, AlluviumSlotState>()
  private nextId = 1

  planSegments(key: string, text: string, now: number = performance.now()): AlluviumSegment[] {
    if (text.length === 0) {
      const existing = this.slots.get(key)
      if (existing) {
        existing.settledLen = 0
        existing.lastLen = 0
        existing.windows = []
        existing.lastSyncAt = now
      }
      return []
    }

    let state = this.slots.get(key)
    if (!state) {
      state = {
        settledLen: 0,
        lastLen: 0,
        lastSyncAt: now,
        windows: []
      }
      this.slots.set(key, state)
    }

    // Promote expired fade windows into the immutable plain prefix.
    while (
      state.windows.length > 0 &&
      now - state.windows[0].startedAt >= state.windows[0].durationMs
    ) {
      const expired = state.windows.shift()!
      state.settledLen = Math.max(state.settledLen, expired.end)
    }

    let prevEnd =
      state.windows.length > 0 ? state.windows[state.windows.length - 1].end : state.settledLen

    if (text.length < prevEnd) {
      // Text shrank (e.g. Markdown `**bold**` closing and shortening raw string length):
      // clamp settledLen and windows cleanly without restarting already-revealed offsets.
      state.settledLen = Math.min(state.settledLen, text.length)
      const clamped: AlluviumFadeWindow[] = []
      for (const w of state.windows) {
        if (w.start >= text.length) continue
        const start = Math.max(state.settledLen, w.start)
        const end = Math.min(text.length, w.end)
        if (end > start) {
          w.start = start
          w.end = end
          clamped.push(w)
        }
      }
      state.windows = clamped
      state.lastLen = text.length
      state.lastSyncAt = now
      prevEnd = text.length
    } else if (text.length > prevEnd) {
      const delta = text.length - prevEnd
      if (
        delta >= AlluviumRevealLedger.VELOCITY_BURST_CHARS &&
        now - state.lastSyncAt <= AlluviumRevealLedger.VELOCITY_BURST_WINDOW_MS
      ) {
        // Velocity solid bypass during bursts: skip fade and reveal immediately.
        state.settledLen = text.length
        state.windows = []
      } else {
        const lastWindow = state.windows[state.windows.length - 1]
        if (lastWindow && now - lastWindow.startedAt < AlluviumRevealLedger.WINDOW_COALESCE_MS) {
          lastWindow.end = text.length
        } else {
          state.windows.push({
            id: this.nextId++,
            start: prevEnd,
            end: text.length,
            startedAt: now,
            durationMs: AlluviumRevealLedger.FADE_DURATION_MS
          })
        }
      }
      state.lastLen = text.length
      state.lastSyncAt = now
    }

    const segments: AlluviumSegment[] = []
    if (state.settledLen > 0) {
      segments.push({ kind: 'plain', text: text.slice(0, state.settledLen) })
    }
    let cursor = state.settledLen
    for (const w of state.windows) {
      const start = Math.max(cursor, w.start)
      const end = Math.min(text.length, w.end)
      if (end > start) {
        segments.push({
          kind: 'fade',
          id: w.id,
          text: text.slice(start, end),
          startedAt: w.startedAt,
          durationMs: w.durationMs
        })
        cursor = end
      }
    }
    if (cursor < text.length) {
      segments.push({ kind: 'plain', text: text.slice(cursor) })
    }
    return segments
  }

  reset(): void {
    this.slots.clear()
    this.nextId = 1
  }
}

export interface AlluviumPhraseSpanProps {
  text: string
  startedAt: number
  durationMs: number
  reduceMotion: boolean
}

export function AlluviumPhraseSpan({
  text,
  startedAt,
  durationMs,
  reduceMotion
}: AlluviumPhraseSpanProps): ReactElement {
  const spanRef = useRef<HTMLSpanElement | null>(null)

  useLayoutEffect(() => {
    if (reduceMotion) return
    const el = spanRef.current
    if (!el || typeof el.animate !== 'function') return

    const elapsed = Math.max(0, performance.now() - startedAt)
    const remaining = durationMs - elapsed
    if (remaining <= MIN_REMAINING_ANIMATION_MS) return

    const startOpacity = Math.min(1, elapsed / durationMs)
    const animation = el.animate([{ opacity: startOpacity }, { opacity: 1 }], {
      duration: remaining,
      easing: ALLUVIUM_FADE_EASING,
      fill: 'forwards'
    })

    return () => {
      animation?.cancel?.()
    }
  }, [startedAt, durationMs, reduceMotion])

  return (
    <span ref={spanRef} data-alluvium-phrase={reduceMotion ? 'reduced' : 'fade'}>
      {text}
    </span>
  )
}

type AlluviumWrappedTag =
  | 'p'
  | 'li'
  | 'blockquote'
  | 'td'
  | 'th'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'

type AlluviumBlockProps<Tag extends AlluviumWrappedTag> = ComponentPropsWithoutRef<Tag> & ExtraProps

const INLINE_TEXT_TAGS = new Set([
  'strong',
  'em',
  'b',
  'i',
  'u',
  's',
  'del',
  'ins',
  'mark',
  'small',
  'span',
  'a',
  'sub',
  'sup'
])

// Mirror Streamdown's default block classes & data attributes so settling from activeBlock
// to static SettledMarkdownBlock produces zero layout shift.
const STREAMDOWN_TAG_DEFAULTS: Partial<
  Record<AlluviumWrappedTag, { className: string; dataStreamdown: string }>
> = {
  li: { className: 'py-1 [&>p]:inline', dataStreamdown: 'list-item' },
  blockquote: {
    className: 'my-4 border-muted-foreground/30 border-l-4 pl-4 text-muted-foreground italic',
    dataStreamdown: 'blockquote'
  },
  th: {
    className: 'whitespace-nowrap px-4 py-2 text-left font-semibold text-sm',
    dataStreamdown: 'table-header-cell'
  },
  td: { className: 'px-4 py-2 text-sm', dataStreamdown: 'table-cell' },
  h1: { className: 'mt-6 mb-2 font-semibold text-3xl', dataStreamdown: 'heading-1' },
  h2: { className: 'mt-6 mb-2 font-semibold text-2xl', dataStreamdown: 'heading-2' },
  h3: { className: 'mt-6 mb-2 font-semibold text-xl', dataStreamdown: 'heading-3' },
  h4: { className: 'mt-6 mb-2 font-semibold text-lg', dataStreamdown: 'heading-4' },
  h5: { className: 'mt-6 mb-2 font-semibold text-base', dataStreamdown: 'heading-5' },
  h6: { className: 'mt-6 mb-2 font-semibold text-sm', dataStreamdown: 'heading-6' }
}

function isUnwrappableParagraphChild(children: ReactNode): boolean {
  const items = (Array.isArray(children) ? children : [children]).filter(
    (item) => item != null && item !== ''
  )
  if (items.length !== 1 || !isValidElement(items[0])) return false
  const props = items[0].props as { node?: { tagName?: string }; [key: string]: unknown }
  const tagName = props.node?.tagName
  if (tagName === 'img') return true
  if (tagName === 'code' && 'data-block' in props) return true
  return false
}

function renderStringSegments(
  text: string,
  slotKey: string,
  ledger: AlluviumRevealLedger,
  reduceMotion: boolean,
  fragmentKey: string
): ReactNode {
  if (text.length === 0 || text.trim().length === 0) return text

  const segments = ledger.planSegments(slotKey, text)
  if (segments.length === 0) return text
  if (segments.length === 1 && segments[0].kind === 'plain') {
    return segments[0].text
  }

  return (
    <Fragment key={fragmentKey}>
      {segments.map((seg, segIdx) =>
        seg.kind === 'plain' ? (
          <Fragment key={`p-${segIdx}`}>{seg.text}</Fragment>
        ) : (
          <AlluviumPhraseSpan
            key={`f-${seg.id}`}
            text={seg.text}
            startedAt={seg.startedAt}
            durationMs={seg.durationMs}
            reduceMotion={reduceMotion}
          />
        )
      )}
    </Fragment>
  )
}

function renderAlluviumNode(
  child: ReactNode,
  index: number,
  slotPrefix: string,
  ledger: AlluviumRevealLedger,
  reduceMotion: boolean
): ReactNode {
  if (typeof child === 'string') {
    return renderStringSegments(
      child,
      `${slotPrefix}:${index}`,
      ledger,
      reduceMotion,
      `seg-${index}`
    )
  }

  if (isValidElement(child)) {
    const props = child.props as { node?: { tagName?: string }; children?: ReactNode }
    const tagName = typeof child.type === 'string' ? child.type : props.node?.tagName
    if (tagName && INLINE_TEXT_TAGS.has(tagName) && props.children !== undefined) {
      const wrappedInline = renderAlluviumChildren(
        props.children,
        `${slotPrefix}:${index}:${tagName}`,
        ledger,
        reduceMotion
      )
      return cloneElement(
        child as ReactElement<{ children?: ReactNode }>,
        child.key == null ? { key: `el-${index}` } : undefined,
        wrappedInline
      )
    }
  }

  return child
}

export function renderAlluviumChildren(
  children: ReactNode,
  slotPrefix: string,
  ledger: AlluviumRevealLedger,
  reduceMotion: boolean
): ReactNode {
  if (children == null || typeof children === 'boolean') return children

  // Normalize single child to index 0 so `"Hello "` -> `["Hello ", <strong>...</strong>]`
  // keeps the exact same ledger slot key for `"Hello "` without re-fading.
  if (!Array.isArray(children)) {
    return renderAlluviumNode(children, 0, slotPrefix, ledger, reduceMotion)
  }

  return children.map((child, idx) =>
    renderAlluviumNode(child, idx, slotPrefix, ledger, reduceMotion)
  )
}

function buildSlotPrefix(
  blockIndex: number,
  tag: AlluviumWrappedTag,
  node: ExtraProps['node'],
  instanceId: string
): string {
  const start = node?.position?.start
  const posPart = start ? `${start.line}:${start.column}` : 'nopos'
  return `${blockIndex}:${tag}@${posPart}:${instanceId}`
}

function createWrappedTagComponent<Tag extends AlluviumWrappedTag>(
  tag: Tag,
  baseOverride: Components[Tag],
  ledger: AlluviumRevealLedger,
  blockIndex: number,
  reduceMotion: boolean
): ComponentType<JSX.IntrinsicElements[Tag] & ExtraProps> {
  const Wrapped = ({
    children,
    className,
    node,
    ...rest
  }: AlluviumBlockProps<Tag>): ReactElement => {
    const instanceId = useId()
    const slotPrefix = buildSlotPrefix(blockIndex, tag, node, instanceId)

    if (tag === 'p' && !baseOverride && isUnwrappableParagraphChild(children)) {
      return <Fragment>{children}</Fragment>
    }

    const wrappedChildren = renderAlluviumChildren(children, slotPrefix, ledger, reduceMotion)

    if (baseOverride) {
      return createElement(
        baseOverride as ComponentType<Record<string, unknown>>,
        { ...rest, className, node },
        wrappedChildren
      )
    }

    const defaults = STREAMDOWN_TAG_DEFAULTS[tag]
    if (!defaults) {
      return createElement(tag, { ...rest, className }, wrappedChildren)
    }

    return createElement(
      tag,
      {
        ...rest,
        className: cn(defaults.className, className),
        'data-streamdown': defaults.dataStreamdown
      },
      wrappedChildren
    )
  }

  Wrapped.displayName = `Alluvium(${tag})`
  return Wrapped as ComponentType<JSX.IntrinsicElements[Tag] & ExtraProps>
}

/**
 * Builds Streamdown `components` overrides that slice streaming text into Alluvium
 * plain + WAAPI opacity fade spans in React JSX (React owns 100% of DOM nodes).
 */
export function createAlluviumMarkdownComponents(
  baseComponents: Components | undefined,
  ledger: AlluviumRevealLedger,
  blockIndex: number,
  reduceMotion: boolean
): Components {
  return {
    ...baseComponents,
    p: createWrappedTagComponent('p', baseComponents?.p, ledger, blockIndex, reduceMotion),
    li: createWrappedTagComponent('li', baseComponents?.li, ledger, blockIndex, reduceMotion),
    blockquote: createWrappedTagComponent(
      'blockquote',
      baseComponents?.blockquote,
      ledger,
      blockIndex,
      reduceMotion
    ),
    td: createWrappedTagComponent('td', baseComponents?.td, ledger, blockIndex, reduceMotion),
    th: createWrappedTagComponent('th', baseComponents?.th, ledger, blockIndex, reduceMotion),
    h1: createWrappedTagComponent('h1', baseComponents?.h1, ledger, blockIndex, reduceMotion),
    h2: createWrappedTagComponent('h2', baseComponents?.h2, ledger, blockIndex, reduceMotion),
    h3: createWrappedTagComponent('h3', baseComponents?.h3, ledger, blockIndex, reduceMotion),
    h4: createWrappedTagComponent('h4', baseComponents?.h4, ledger, blockIndex, reduceMotion),
    h5: createWrappedTagComponent('h5', baseComponents?.h5, ledger, blockIndex, reduceMotion),
    h6: createWrappedTagComponent('h6', baseComponents?.h6, ledger, blockIndex, reduceMotion)
  }
}
