// 步骤下的工具调用：默认折叠，只显示计数；展开后逐行显示工具名、耗时、结果摘要。
// 每个工具行至少显示 400 ms 由引擎保证（sim/engine.ts normalizeEvents），这里只管画。
// 产品里这一块复用 ToolTraceCard；它依赖 assistant-ui 与 i18n，不能脱离 App 渲染，所以原型里是轻量版。

import { AnimatePresence, motion } from 'motion/react'
import {
  BookMarked,
  ChevronDown,
  FileText,
  Globe,
  Library,
  Mail,
  MessageSquare,
  MousePointer2
} from 'lucide-react'

import { cn } from '@shared/lib/cn'

import type { RunToolCall, ToolName } from '../../fixtures'
import { useLabMotion } from '../../lab'

const TOOL_ICON: Record<ToolName, typeof Mail> = {
  邮件: Mail,
  Teams: MessageSquare,
  Notion: FileText,
  KOS: BookMarked,
  Library,
  'Browser Use': Globe,
  'Computer Use': MousePointer2
}

export function formatToolMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

export interface ToolToggleProps {
  calls: readonly RunToolCall[]
  open: boolean
  onToggle: () => void
  controlsId: string
}

/** 「3 次工具调用」折叠条 */
export function ToolToggle({ calls, open, onToggle, controlsId }: ToolToggleProps): React.JSX.Element | null {
  const m = useLabMotion()
  if (calls.length === 0) return null
  const live = calls.filter((c) => c.status === 'running').length
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controlsId}
      data-tool-toggle=""
      className="flex h-6 items-center gap-1 rounded-[var(--r-ctl)] px-1.5 text-micro text-ink-fg-3 transition-colors hover:bg-ink-fg/5 hover:text-ink-fg-1"
    >
      <span className="tabular-nums">{calls.length} 次工具调用</span>
      {live > 0 ? <span className="tabular-nums text-ink-fg-2">· {live} 个进行中</span> : null}
      <motion.span
        className="inline-grid"
        initial={false}
        animate={{ rotate: open ? 180 : 0 }}
        transition={m.reduced ? m.instant : m.spring('swap')}
      >
        <ChevronDown size={12} />
      </motion.span>
    </button>
  )
}

export interface ToolCallListProps {
  id: string
  calls: readonly RunToolCall[]
  /** 失败的那次调用（出错变体里最后一次）：结果用失败色 */
  failedCallId?: string
}

export function ToolCallList({ id, calls, failedCallId }: ToolCallListProps): React.JSX.Element {
  const m = useLabMotion()
  return (
    <ul id={id} className="mt-1 ml-0.5 space-y-0.5 border-l border-ink-border/40 pl-3" data-tool-list="">
      <AnimatePresence initial={false}>
        {calls.map((c) => {
          const Icon = TOOL_ICON[c.tool]
          const running = c.status === 'running'
          const failed = c.id === failedCallId && !running
          return (
            <motion.li
              key={c.id}
              layout="position"
              data-call-id={c.id}
              data-call-status={c.status}
              initial={{ opacity: 0, y: m.reduced ? 0 : 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={m.reduced ? m.fade : m.spring('swap')}
              className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-start gap-x-2 py-0.5"
            >
              <Icon size={12} className="mt-[2px] text-ink-fg-3" aria-hidden />
              <div className="min-w-0">
                <p className="truncate text-meta text-ink-fg-1">
                  <span className="mr-1.5 text-ink-fg-3">{c.tool}</span>
                  {c.action}
                </p>
                <p
                  className={cn(
                    'truncate text-micro',
                    failed ? 'text-fail' : running ? 'text-ink-fg-3' : 'text-ink-fg-2'
                  )}
                >
                  {running ? '进行中' : c.result}
                </p>
              </div>
              <span
                className={cn(
                  'font-mono text-micro tabular-nums',
                  running ? 'text-coral' : 'text-ink-fg-3'
                )}
              >
                {running ? '…' : formatToolMs(c.ms ?? 0)}
              </span>
            </motion.li>
          )
        })}
      </AnimatePresence>
    </ul>
  )
}
