// 步骤下的工具调用：默认折叠，只显示计数；展开后逐行显示工具名、耗时、结果摘要。
// 每个工具行至少显示多久（run.toolMin）是生产者的事，这里只管画。

import { AnimatePresence, motion } from 'motion/react'
import {
  BookMarked,
  ChevronDown,
  FileText,
  Globe,
  Library,
  Mail,
  MessageSquare,
  MousePointer2,
  Wrench
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { useSharedMotion } from './motion-env'
import type { ActivityToolCall } from './types'

type ToolIconComponent = typeof Mail

/** 图标按工具机器名里的关键词挑；认不出的用扳手 */
const TOOL_ICON_BY_NAME: readonly (readonly [RegExp, ToolIconComponent])[] = [
  [/mail/i, Mail],
  [/teams/i, MessageSquare],
  [/notion/i, FileText],
  [/kos/i, BookMarked],
  [/library/i, Library]
]

function toolIcon(call: ActivityToolCall): ToolIconComponent {
  if (call.live === 'browser') return Globe
  if (call.live === 'computer') return MousePointer2
  return TOOL_ICON_BY_NAME.find(([pattern]) => pattern.test(call.name))?.[1] ?? Wrench
}

function formatToolMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

export interface ToolToggleProps {
  calls: readonly ActivityToolCall[]
  open: boolean
  onToggle: () => void
  controlsId: string
}

/** 「3 次工具调用」折叠条 */
export function ToolToggle({
  calls,
  open,
  onToggle,
  controlsId
}: ToolToggleProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const m = useSharedMotion()
  const microCls = useCjkMonoSwap('text-micro')
  if (calls.length === 0) return null
  const live = calls.filter((c) => c.status === 'running').length
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controlsId}
      data-tool-toggle=""
      className={cn(
        'flex h-6 items-center gap-1 rounded-[var(--r-ctl)] px-1.5 text-ink-fg-3 transition-colors hover:bg-ink-fg/5 hover:text-ink-fg-1',
        microCls
      )}
    >
      <span className="tabular-nums">{t('agentActivity.toolCount', { count: calls.length })}</span>
      {live > 0 ? (
        <span className="tabular-nums text-ink-fg-2">
          {t('agentActivity.toolLive', { count: live })}
        </span>
      ) : null}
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
  calls: readonly ActivityToolCall[]
}

export function ToolCallList({ id, calls }: ToolCallListProps): React.JSX.Element {
  const { t } = useTranslation()
  const m = useSharedMotion()
  const microCls = useCjkMonoSwap('text-micro')
  const metaCls = useCjkMonoSwap('text-meta')
  return (
    <ul
      id={id}
      className="mt-1 ml-0.5 space-y-0.5 border-l border-ink-border/40 pl-3"
      data-tool-list=""
    >
      <AnimatePresence initial={false}>
        {calls.map((c) => {
          const Icon = toolIcon(c)
          const running = c.status === 'running'
          const failed = c.status === 'failed'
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
              <span className={cn('flex h-[1lh] items-center text-ink-fg-3', metaCls)}>
                <Icon size={12} aria-hidden />
              </span>
              <div className="min-w-0">
                <p className={cn('truncate text-ink-fg-1', metaCls)}>
                  <span className="mr-1.5 text-ink-fg-3">{c.label}</span>
                  {c.detail}
                </p>
                <p
                  className={cn(
                    'truncate',
                    microCls,
                    failed ? 'text-fail' : running ? 'text-ink-fg-3' : 'text-ink-fg-2'
                  )}
                >
                  {running ? t('agentActivity.toolRunning') : c.result}
                </p>
              </div>
              <span className={cn('flex h-[1lh] items-center', metaCls)}>
                <span
                  className={cn(
                    'font-mono text-micro tabular-nums',
                    running ? 'text-coral' : 'text-ink-fg-3'
                  )}
                >
                  {running ? '…' : c.durationMs !== undefined ? formatToolMs(c.durationMs) : null}
                </span>
              </span>
            </motion.li>
          )
        })}
      </AnimatePresence>
    </ul>
  )
}
