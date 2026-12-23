// 执行记录开头的触发说明：怎么触发的、什么时候、现在什么状态，下面收着完整触发指令。
// 团队页的执行详情和 /sessions 打开的执行会话共用。
//
// 🔴 数据来自 run 行的 triggerKind/triggerFiredAtIso，**不是**会话首条 user 消息（那是 4-7KB
// 任务契约 prompt，直接渲染 = 点开一次执行先看 7KB 系统指令）。摘掉的那段原文默认收起，紧跟着
// 触发说明，放在记录末尾会找不到。

import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Check, Copy } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'

import { reportFullTime, reportTimeText } from './reportName'
import { triggerLabelKey } from './team/runTranscript'

/** detail 是触发条件的一句话补充（如命中邮件的主题），没有就只显示种类。宽度跟着消息列。 */
export function RunTriggerLine({
  triggerKind,
  firedAt,
  detail,
  status,
  prompt
}: {
  triggerKind: string | null | undefined
  /** ISO 字符串或毫秒。 */
  firedAt: string | number | null | undefined
  detail?: string | null
  status?: ReactNode
  prompt?: string | null
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const trigger = t(triggerLabelKey(triggerKind))
  return (
    <div className="mx-auto mb-5 w-full max-w-[var(--thread-max-width)]" data-run-trigger>
      <div className="flex flex-wrap items-center gap-x-1.5 text-aux text-ink-fg-2">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {detail ? `${trigger} · ${detail}` : trigger}
        </span>
        {firedAt != null && firedAt !== '' && firedAt !== 0 && (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0 tabular-nums" title={reportFullTime(firedAt, i18n?.language)}>
              {reportTimeText(firedAt, t)}
            </span>
          </>
        )}
        {status != null && (
          <>
            <span aria-hidden>·</span>
            {status}
          </>
        )}
      </div>
      {prompt != null && prompt !== '' && <RunRawPrompt prompt={prompt} />}
    </div>
  )
}

/** 任务契约 prompt 原文，默认收起，带复制。 */
function RunRawPrompt({ prompt }: { prompt: string }): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    // fire-and-forget：剪贴板失败（权限/环境）不值得打断阅读，按钮态不翻即无声。
    void navigator.clipboard?.writeText(prompt).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="mt-1" data-run-raw-prompt>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className={cn(
            'flex min-w-0 items-center gap-1.5 rounded-[var(--r-small)] text-left text-aux text-ink-fg-2',
            'transition-colors duration-fast hover:text-ink-fg',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60'
          )}
        >
          <CollapseChevron expanded={open} />
          <span className="truncate">{t('team.record.rawPrompt.title')}</span>
        </button>
        <HoverTip asChild text={t('team.record.rawPrompt.copy')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={copy}
            aria-label={t('team.record.rawPrompt.copy')}
            className="w-7 shrink-0 px-0 text-ink-fg-2"
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          </Button>
        </HoverTip>
      </div>
      {open && (
        <pre className="scrollbar-thin mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap font-mono text-meta text-ink-fg-2 [overflow-wrap:anywhere]">
          {prompt}
        </pre>
      )}
    </div>
  )
}
