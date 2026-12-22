// 列表顶上的输入框：写一件事，回车就加。右边那颗按钮决定加完交给助手还是自己做。

import { useEffect, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDraft } from '@shared/hooks/useDraft'

import { isEnterKey, isEscapeKey } from '../matters/matterKeys'
import { useTasksView, type NewTaskOwner } from './tasksStore'

export function TaskAddInput({
  inputRef,
  assistantAvailable,
  onAdd
}: {
  inputRef: Ref<HTMLInputElement>
  /** 助手关着时只能自己做，不出右边那颗按钮 */
  assistantAvailable: boolean
  /** 没加成时 reject，写的字放回来 */
  onAdd(title: string, owner: NewTaskOwner): Promise<void>
}): React.ReactElement {
  const { t } = useTranslation()
  const { draft: kept, save, clear } = useDraft<string>('tasks:new')
  const [title, setTitle] = useState(() => kept ?? '')
  const remembered = useTasksView((state) => state.newOwner)
  const setNewOwner = useTasksView((state) => state.setNewOwner)
  const owner = assistantAvailable ? remembered : 'me'
  useEffect(() => {
    if (title) save(title)
    else clear()
  }, [clear, save, title])

  const submit = (): void => {
    const next = title.trim()
    if (!next) return
    setTitle('')
    // 等待期间可能已经在写下一条，那时不覆盖。
    onAdd(next, owner).catch(() => setTitle((current) => current || next))
  }
  const placeholder = t(owner === 'agent' ? 'tasks.add.agent' : 'tasks.add.me')

  return (
    <div className="flex h-8 items-center rounded-[var(--r-ctl)] bg-[var(--surface-card)] pr-1 focus-within:ring-2 focus-within:ring-coral/70">
      <input
        ref={inputRef}
        value={title}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (isEnterKey(event)) {
            event.preventDefault()
            submit()
          } else if (isEscapeKey(event)) {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent px-3 text-body text-ink-fg outline-none placeholder:text-ink-fg-3"
      />
      {assistantAvailable ? (
        <HoverTip asChild text={t('tasks.add.switch')}>
          <button
            type="button"
            aria-label={t('common.labelValue', {
              label: t('tasks.add.switch'),
              value: t(`tasks.add.owner.${owner}`)
            })}
            onClick={() => setNewOwner(owner === 'agent' ? 'me' : 'agent')}
            className="h-6 shrink-0 whitespace-nowrap rounded-[var(--r-ctl)] px-2 text-aux text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            {t(`tasks.add.owner.${owner}`)}
          </button>
        </HoverTip>
      ) : null}
    </div>
  )
}
