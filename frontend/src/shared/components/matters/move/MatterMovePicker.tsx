// 「移到哪个事项」：搜索、选一个，或者当场新建一个。焦点一直在输入框里，方向键选。

import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Inbox, Plus } from 'lucide-react'

import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from '../hooks'
import { PickerLoading } from '../MatterRelationsSection'
import type { MoveDestination } from './useMoveTasks'

const SEARCH_DEBOUNCE_MS = 200

export interface MatterMovePickerProps {
  open: boolean
  anchorRef: RefObject<HTMLElement | null>
  align?: 'start' | 'end'
  /** 任务现在所在的事项，不列出来 */
  fromMatterId: string
  fromInbox: boolean
  /** 新建事项时预填的名字 */
  suggestedTitle: string
  onPick(to: MoveDestination): void
  onClose(): void
}

export function MatterMovePicker({
  open,
  anchorRef,
  align = 'start',
  onClose,
  ...body
}: MatterMovePickerProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Popmenu
      open={open}
      onClose={onClose}
      ariaLabel={t('matters.move.pick')}
      triggerRef={anchorRef}
      align={align}
      width={280}
      maxHeight={360}
      portal
    >
      {/* 关上就卸载：下次打开从空的搜索词开始。 */}
      <PickerBody {...body} />
    </Popmenu>
  )
}

interface Option {
  id: string
  label: string
  icon?: React.ReactNode
  run(): void
}

function PickerBody({
  fromMatterId,
  fromInbox,
  suggestedTitle,
  onPick
}: Pick<
  MatterMovePickerProps,
  'fromMatterId' | 'fromInbox' | 'suggestedTitle' | 'onPick'
>): React.ReactElement {
  const { t } = useTranslation()
  const api = useMattersApi()
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [naming, setNaming] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const typed = text.trim()
  const q = useDebouncedValue(text, SEARCH_DEBOUNCE_MS).trim()
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), [])
  useEffect(() => {
    if (naming) inputRef.current?.select()
  }, [naming])

  // 和「添加到事项…」共用同一份候选缓存。
  const candidates = useQuery({
    queryKey: qk.matters.captureCandidates(q),
    queryFn: () => api.list({ q: q || undefined, limit: q ? 20 : 12 }),
    staleTime: 15_000,
    enabled: !naming
  })

  const inboxName = t('matters.builtin.inbox')
  const create = (): void => onPick({ kind: 'new', title: typed })
  const options: Option[] = naming
    ? []
    : [
        ...(!fromInbox && inboxName.toLowerCase().includes(typed.toLowerCase())
          ? [
              {
                id: 'inbox',
                label: inboxName,
                icon: <Inbox size={14} strokeWidth={1.75} aria-hidden />,
                run: () => onPick({ kind: 'inbox' })
              }
            ]
          : []),
        ...(candidates.data?.items ?? [])
          .filter(
            (matter) =>
              matter.public_id !== fromMatterId &&
              matter.builtin !== 'inbox' &&
              matter.status !== 'done' &&
              matter.status !== 'canceled'
          )
          .map((matter) => ({
            id: matter.public_id,
            label: matter.title,
            run: () => onPick({ kind: 'matter', publicId: matter.public_id })
          }))
      ]
  options.push({
    id: 'new',
    label: typed ? t('matters.move.createNamed', { title: typed }) : t('matters.create.title'),
    icon: <Plus size={14} aria-hidden />,
    run: () => {
      if (typed) create()
      else {
        setText(suggestedTitle)
        setNaming(true)
      }
    }
  })
  const active = Math.min(activeIndex, options.length - 1)

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
      setActiveIndex(next)
      document
        .getElementById(`${listId}-${options[next]!.id}`)
        ?.scrollIntoView?.({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      if (!naming || typed) options[active]?.run()
    } else if (event.key === 'Escape' && (naming || text)) {
      // 一次退一层：先回到选事项，再清掉搜索词，最后才由浮层自己关上。
      setNaming(false)
      setText('')
    } else {
      // Home、End、空格这些留给输入框，别让浮层当成菜单按键。
      if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
      return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  const label = t(naming ? 'matters.move.newName' : 'matters.move.search')
  return (
    <div className="p-1.5">
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={`${listId}-${options[active]!.id}`}
        aria-label={label}
        placeholder={label}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setActiveIndex(0)
        }}
        onKeyDown={onKeyDown}
        className="h-[34px] w-full rounded-[var(--r-ctl)] bg-[var(--surface-card)] px-2.5 text-body text-ink-fg outline-none placeholder:text-ink-fg-3"
      />
      {candidates.isError && !naming ? (
        <QueryErrorState
          title={t('matters.capture.candidatesFailed')}
          error={candidates.error}
          retrying={candidates.isFetching}
          onRetry={() => void candidates.refetch()}
        />
      ) : null}
      <ul
        id={listId}
        role="listbox"
        aria-label={t('matters.move.pick')}
        // 高度固定：候选是后到的，边输边变，浮层不能跟着跳或长到窗口外面去。
        className={cn('mt-1 overflow-y-auto', !naming && 'h-[264px]')}
      >
        {options.map((option, index) => (
          // 焦点留在输入框里，键盘经 aria-activedescendant 选；这里只接鼠标。
          <li
            key={option.id}
            id={`${listId}-${option.id}`}
            role="option"
            aria-selected={index === active}
            aria-disabled={(naming && !typed) || undefined}
            onMouseMove={() => setActiveIndex(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!naming || typed) option.run()
            }}
            className={cn(
              'flex min-h-8 cursor-default items-center gap-2 rounded-[var(--r-ctl)] px-2.5 py-1 text-body text-ink-fg',
              index === active && 'bg-ink-fg/[0.06]',
              naming && !typed && 'opacity-50'
            )}
          >
            {option.icon ? <span className="shrink-0 text-ink-fg-3">{option.icon}</span> : null}
            <span className="min-w-0 truncate">{option.label}</span>
          </li>
        ))}
        {candidates.isPending && !naming ? (
          <li role="presentation">
            <PickerLoading />
          </li>
        ) : null}
      </ul>
    </div>
  )
}
