// 详情底部的「和它说一句」：发到这件事项的对话里，并带上这条任务。

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { MatterTask } from '@shared/api/matters'
import { ArrowUpIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDraft } from '@shared/hooks/useDraft'
import { recomputeObjectTabLock } from '@shared/state/tab-workspace-bridge'
import { taskSayDraftKey } from '@shared/state/task-drafts'

import { isEnterKey, isEscapeKey } from '../matters/matterKeys'
import { sayToAssistant } from './sayToAssistant'

export function TaskSayBox({ task }: { task: MatterTask }): React.ReactElement {
  const { t } = useTranslation()
  const { draft: kept, save, clear } = useDraft<string>(taskSayDraftKey(task.id))
  const [text, setText] = useState(() => kept ?? '')
  useEffect(() => {
    if (text) save(text)
    else clear()
    recomputeObjectTabLock('task', task.id)
  }, [clear, save, task.id, text])

  const send = (): void => {
    const next = text.trim()
    if (!next) return
    sayToAssistant(task, next)
    setText('')
  }
  return (
    <div className="flex h-10 max-w-[680px] items-center rounded-[var(--r-card)] bg-[var(--surface-card)] pr-1.5 focus-within:ring-2 focus-within:ring-coral/70">
      {/* eslint-disable-next-line mailagent/no-raw-control -- 底色和焦点框画在外面那一格上，发送按钮也在里面 */}
      <input
        value={text}
        placeholder={t('tasks.say.placeholder')}
        aria-label={t('tasks.say.placeholder')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (isEnterKey(event)) {
            event.preventDefault()
            send()
          } else if (isEscapeKey(event)) {
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.closest<HTMLElement>('[data-task-pane]')?.focus()
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent px-3 text-body text-ink-fg outline-none placeholder:text-ink-fg-3"
      />
      <HoverTip asChild text={t('tasks.say.send')}>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('tasks.say.send')}
          disabled={text.trim() === ''}
          onClick={send}
          className="size-7"
        >
          <ArrowUpIcon active={false} />
        </Button>
      </HoverTip>
    </div>
  )
}
