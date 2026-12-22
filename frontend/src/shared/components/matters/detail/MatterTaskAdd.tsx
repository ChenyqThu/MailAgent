// 任务列表末尾的输入框：回车就加上，焦点留在框里接着写下一条。

import { useEffect, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { ChevronDownIcon, PlusIcon } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { useDraft } from '@shared/hooks/useDraft'
import { cn } from '@shared/lib/cn'

import { isEnterKey, isEscapeKey } from '../matterKeys'
import { MATTER_TASK_KINDS, type MatterTaskKind } from './matterTasks'

const PLACEHOLDER_KEYS = {
  action: 'matters.tasks.add',
  blocker: 'matters.tasks.addBlocker',
  question: 'matters.tasks.addQuestion'
} as const satisfies Record<MatterTaskKind, string>

export function MatterTaskAdd({
  matterId,
  inputRef,
  onAdd
}: {
  matterId: string
  inputRef: Ref<HTMLInputElement>
  /** 写入失败时 reject，写的字放回输入框。失败提示由调用方给。 */
  onAdd(input: { kind: MatterTaskKind; title: string }): Promise<unknown>
}): React.ReactElement {
  const { t } = useTranslation()
  const { draft: kept, save, clear } = useDraft<string>(`${matterId}:task:new`)
  const [title, setTitle] = useState(() => kept ?? '')
  const [kind, setKind] = useState<MatterTaskKind>('action')
  const [kindOpen, setKindOpen] = useState(false)
  const kindRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (title) save(title)
    else clear()
  }, [clear, save, title])

  const submit = (): void => {
    const next = title.trim()
    if (!next) return
    setTitle('')
    // 等待期间可能已经在写下一条，那时不覆盖。
    onAdd({ kind, title: next }).catch(() => setTitle((current) => current || next))
  }

  return (
    <div
      data-testid="matter-task-add"
      className="group/add flex min-h-9 items-center gap-1.5 rounded-[var(--r-card)] pl-1.5 pr-2.5 transition-colors duration-fast ease-standard focus-within:bg-ink-fg/[0.04] hover:bg-ink-fg/[0.04]"
    >
      <span className="relative inline-flex">
        <HoverTip asChild text={t('matters.tasks.addKind')}>
          <button
            ref={kindRef}
            type="button"
            aria-label={t('matters.tasks.addKind')}
            aria-haspopup="menu"
            aria-expanded={kindOpen}
            onClick={() => setKindOpen((open) => !open)}
            className={cn(
              'inline-flex h-7 min-w-7 items-center justify-center gap-0.5 rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
              kind !== 'action' && 'px-1.5 text-aux'
            )}
          >
            {kind === 'action' ? (
              <PlusIcon size={15} />
            ) : (
              <>
                {t(`matters.item.kinds.${kind}`)}
                <ChevronDownIcon size={11} />
              </>
            )}
          </button>
        </HoverTip>
        <Popmenu
          open={kindOpen}
          onClose={() => setKindOpen(false)}
          ariaLabel={t('matters.tasks.addKind')}
          triggerRef={kindRef}
          width={168}
          portal
          items={MATTER_TASK_KINDS.map((value) => ({
            kind: 'radio' as const,
            id: value,
            label: t(`matters.item.kinds.${value}`),
            checked: value === kind,
            closeOnSelect: true,
            onSelect: () => setKind(value)
          }))}
        />
      </span>
      <input
        ref={inputRef}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (isEnterKey(event)) {
            event.preventDefault()
            submit()
          } else if (isEscapeKey(event)) {
            event.stopPropagation()
            event.currentTarget.blur()
          }
        }}
        aria-label={t(PLACEHOLDER_KEYS[kind])}
        placeholder={t(PLACEHOLDER_KEYS[kind])}
        className="h-9 min-w-0 flex-1 bg-transparent text-body text-ink-fg outline-none placeholder:text-ink-fg-3"
      />
      {title ? null : (
        <Kbd
          shortcut="mattersAddItem"
          className="shrink-0 rounded border border-ink-border-soft bg-ink-1 px-1.5 py-0.5 font-mono text-meta leading-none text-ink-fg-3 group-focus-within/add:hidden"
        />
      )}
    </div>
  )
}
