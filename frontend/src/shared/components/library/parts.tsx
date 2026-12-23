// 资料库内容区共用的小件：提示条、文件状态、作者名字。Pill 只有设置页在用。

import { createElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { LibraryFile } from '@shared/api/types/library'
import { useReportConfig } from '@shared/components/agents/hooks'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { CircleAlert, Info, TriangleAlert } from '@shared/components/icons'
import { StatusText } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import { useLibraryDraft } from '@shared/state/library-drafts'

import { knownActorLabel, libraryFileIcon } from './fileMeta'

export type PillTone = 'ink' | 'accent' | 'ok' | 'warn' | 'fail' | 'info' | 'ai'

export function Pill({
  tone = 'ink',
  children,
  title,
  className
}: {
  tone?: PillTone
  children: ReactNode
  title?: string
  className?: string
}): React.ReactElement {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-micro font-medium',
        tone === 'ink' && 'bg-ink-4 text-ink-fg-2',
        tone === 'accent' && 'bg-coral/15 text-coral',
        tone === 'ok' && 'bg-ok/15 text-ok',
        tone === 'warn' && 'bg-warn/15 text-warn',
        tone === 'fail' && 'bg-fail/15 text-fail',
        tone === 'info' && 'bg-info/15 text-info',
        tone === 'ai' && 'bg-ai/15 text-ai',
        className
      )}
    >
      {children}
    </span>
  )
}

/** 内容上方的提示条：图标、一句话，需要时右边带小按钮。 */
export function Notice({
  tone = 'info',
  actions,
  children,
  className
}: {
  tone?: 'info' | 'warn' | 'fail'
  actions?: ReactNode
  children: ReactNode
  className?: string
}): React.ReactElement {
  const Icon = tone === 'info' ? Info : tone === 'warn' ? TriangleAlert : CircleAlert
  return (
    <div
      role={tone === 'info' ? undefined : 'alert'}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--r-ctl)] bg-ink-fg/[0.04] px-3 py-2 text-aux text-ink-fg-1',
        className
      )}
    >
      <div className="flex min-w-[min(100%,240px)] flex-1 items-start gap-2">
        <Icon
          size={14}
          strokeWidth={2}
          aria-hidden
          className={cn(
            'mt-[3px] shrink-0',
            tone === 'info' && 'text-ink-fg-2',
            tone === 'warn' && 'text-warn',
            tone === 'fail' && 'text-fail'
          )}
        />
        <div className="min-w-0 flex-1 leading-5">{children}</div>
      </div>
      {actions == null ? null : (
        <div className="flex shrink-0 flex-wrap items-center gap-1">{actions}</div>
      )}
    </div>
  )
}

/** 正文位置上没有内容可显示时说一句原因。 */
export function PreviewEmpty({
  title,
  hint,
  action
}: {
  title: string
  hint?: string
  action?: ReactNode
}): React.ReactElement {
  return <EmptyState className="flex-1 py-16" title={title} hint={hint} action={action} />
}

/** 文件类型图标：列表里 16px，网格里 32px。 */
export function FileIcon({
  file,
  large = false
}: {
  file: Pick<LibraryFile, 'kind' | 'mime' | 'filename'>
  large?: boolean
}): React.ReactElement {
  return createElement(libraryFileIcon(file), {
    size: large ? 32 : 16,
    strokeWidth: large ? 1.4 : 1.8,
    className: 'shrink-0 text-ink-fg-1',
    'aria-hidden': true
  })
}

/** 列表和网格里跟在文件名后面的状态，只写需要知道的：没保存、解析中、解析失败、文件不在了。 */
export function FileStatus({
  file,
  className
}: {
  file: Pick<LibraryFile, 'id' | 'status' | 'text_status'>
  className?: string
}): React.ReactElement | null {
  const { t } = useTranslation()
  const unsaved = useLibraryDraft(file.id) !== undefined
  if (unsaved) {
    return <StatusText className={className}>{t('library.preview.unsavedPill')}</StatusText>
  }
  if (file.status === 'missing') {
    return (
      <StatusText
        tone="warn"
        title={t('library.preview.fileStatusMissingHint')}
        className={className}
      >
        {t('library.preview.fileStatusMissing')}
      </StatusText>
    )
  }
  if (file.text_status === 'failed') {
    return (
      <StatusText tone="fail" className={className}>
        {t('library.preview.textStatusFailed')}
      </StatusText>
    )
  }
  if (file.text_status === 'pending') {
    return <StatusText className={className}>{t('library.preview.textStatusPending')}</StatusText>
  }
  return null
}

function CustomAgentName({ agentId }: { agentId: string }): React.ReactElement {
  const { t } = useTranslation()
  const { agents } = useReportConfig()
  const title = agents.find((agent) => agent.id === agentId)?.title.trim()
  return <>{title ? title : t('library.common.actorAgentFallback')}</>
}

/** 谁写的文件：你 / 应用之外 / 通用 Agent / 自定义 Agent 的名字；查不到名字就说「AI 助手」。 */
export function ActorName({ who }: { who: string }): React.ReactElement {
  const { t } = useTranslation()
  const known = knownActorLabel(who, t)
  return known === null ? <CustomAgentName agentId={who} /> : <>{known}</>
}
