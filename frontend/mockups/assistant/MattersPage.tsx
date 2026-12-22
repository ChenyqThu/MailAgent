import { Check, ChevronRight, Inbox as InboxIcon, ListFilter, Plus, Search } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import { useEffect, useRef, useState, type JSX } from 'react'
import { Bot } from './Bot'
import type { Task } from './data'
import { Inbox } from './Inbox'
import { INBOX, type Matter } from './matterData'
import { createMatter, goMatter, isOpenTask, toggle } from './matterStore'
import { matterBot, MatterPage } from './MatterPage'
import { MoveUiProvider, useMoveUi } from './MoveUi'
import { agentOf, find, isTyping, set, undo, useStore } from './store'
import { Fold, runKey } from './TaskItem'

type Sort = 'recent' | 'need'

function Row({
  matter,
  tasks,
  current
}: {
  matter: Matter
  tasks: Task[]
  current: boolean
}): JSX.Element {
  const { over } = useMoveUi()
  const { pulse } = useStore()
  const need = tasks.filter((t) => t.group === 'need').length
  const bot = matterBot(tasks)
  return (
    <button
      className="row m-row"
      aria-current={current || undefined}
      data-matter={matter.id}
      data-drop={matter.name}
      data-over={over === matter.name}
      data-pulse={pulse === matter.id}
      onClick={() => goMatter(matter.id)}
    >
      <span className="grow">
        <span className="flex">
          <span className={matter.done ? 'cut grow f2' : 'cut grow'}>{matter.name}</span>
          {bot.agent && <Bot look={agentOf(bot.agent).look} state={bot.state} size={16} />}
          {need > 0 && (
            <span className="acc b xs" aria-label={`${need} 件需要你`}>
              {need}
            </span>
          )}
        </span>
        <span className="cut m-state s f3">
          {matter.state ||
            (tasks.length > 0 ? `${tasks.filter(isOpenTask).length} 件没做完` : '还没有任务')}
        </span>
      </span>
    </button>
  )
}

function Filter({
  only,
  setOnly,
  sort,
  setSort
}: {
  only: boolean
  setOnly: (v: boolean) => void
  sort: Sort
  setSort: (s: Sort) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event): void => {
      if (
        e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)
      )
        setOpen(false)
    }
    addEventListener('mousedown', away)
    addEventListener('keydown', away)
    return () => {
      removeEventListener('mousedown', away)
      removeEventListener('keydown', away)
    }
  }, [open])
  const item = (name: string, on: boolean, run: () => void): JSX.Element => (
    <button role="menuitemcheckbox" aria-checked={on} onClick={run}>
      <span className="tick">{on && <Check size={14} />}</span>
      {name}
    </button>
  )
  return (
    <div ref={box} className="a-bell">
      <button
        className={only ? 'ib on' : 'ib'}
        aria-label="筛选和排序"
        title="筛选和排序"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ListFilter size={16} />
      </button>
      {open && (
        <div className="menu m-menu" role="menu">
          {item('只看需要我的', only, () => setOnly(!only))}
          <hr />
          {item('最近有动静的在前', sort === 'recent', () => setSort('recent'))}
          {item('需要我的在前', sort === 'need', () => setSort('need'))}
        </div>
      )}
    </div>
  )
}

function List(): JSX.Element {
  const { matters, tasks, at, pulse } = useStore()
  const { over } = useMoveUi()
  const [query, setQuery] = useState('')
  const [only, setOnly] = useState(false)
  const [sort, setSort] = useState<Sort>('recent')
  const [adding, setAdding] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const mine = (m: Matter): Task[] => tasks.filter((t) => t.matter === m.name)
  const need = (m: Matter): number => mine(m).filter((t) => t.group === 'need').length
  const inbox = tasks.filter((t) => t.matter === INBOX && isOpenTask(t))
  const running = matterBot(inbox)

  const q = query.trim().toLowerCase()
  const kept = matters.filter(
    (m) =>
      !m.archived &&
      `${m.name}${m.state}`.toLowerCase().includes(q) &&
      (!only || need(m) > 0 || m.id === at)
  )
  const live = kept.filter((m) => !m.done)
  if (sort === 'need') live.sort((a, b) => need(b) - need(a))
  const done = kept.filter((m) => m.done)
  const openDone = showDone || q !== '' || done.some((m) => m.id === at)

  return (
    <div className="m-list-col">
      <div className="lhead">
        <span className="lt b grow">事项</span>
        <button
          className="ib"
          aria-label="新建事项"
          title="新建事项"
          onClick={() => setAdding(true)}
        >
          <Plus size={16} />
        </button>
      </div>
      <div className="m-find">
        <div className="field grow">
          <Search size={14} />
          <input
            aria-label="搜索事项"
            placeholder="搜索事项"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              if (query) setQuery('')
              else e.currentTarget.blur()
            }}
          />
        </div>
        <Filter only={only} setOnly={setOnly} sort={sort} setSort={setSort} />
      </div>
      <div className="scroll">
        <button
          className="row m-row m-inbox"
          aria-current={at === 'inbox' || undefined}
          data-matter="inbox"
          data-drop={INBOX}
          data-over={over === INBOX}
          data-pulse={pulse === 'inbox'}
          onClick={() => goMatter('inbox')}
        >
          <InboxIcon size={16} strokeWidth={1.75} />
          <span className="cut grow">{INBOX}</span>
          {running.agent && (
            <Bot look={agentOf(running.agent).look} state={running.state} size={16} />
          )}
          {inbox.length > 0 && (
            <span className="xs f3" aria-label={`${inbox.length} 件没整理`}>
              {inbox.length}
            </span>
          )}
        </button>
        {adding && (
          <input
            autoFocus
            className="in m-new"
            aria-label="新事项的名字"
            placeholder="新事项的名字"
            onBlur={() => setAdding(false)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              const name = e.currentTarget.value.trim()
              if (e.key === 'Enter' && name) {
                createMatter(name)
                // 建好接着写第一件事
                requestAnimationFrame(() =>
                  document.querySelector<HTMLElement>('.m-content .m-add textarea')?.focus()
                )
              } else if (e.key !== 'Escape') return
              setAdding(false)
            }}
          />
        )}
        <AnimatePresence initial={false}>
          {live.map((m) => (
            <Fold key={m.id}>
              <Row matter={m} tasks={mine(m)} current={m.id === at} />
            </Fold>
          ))}
        </AnimatePresence>
        {live.length === 0 && (q || only) && <p className="empty s f3">没有符合的事项</p>}
        {done.length > 0 && (
          <>
            <button
              className="a-gh xs f3"
              aria-expanded={openDone}
              onClick={() => setShowDone(!showDone)}
            >
              已完成 <span>{done.length}</span>
              <ChevronRight size={12} className="a-turn" />
            </button>
            {openDone &&
              done.map((m) => <Row key={m.id} matter={m} tasks={mine(m)} current={m.id === at} />)}
          </>
        )}
      </div>
    </div>
  )
}

function Screen(): JSX.Element {
  const { at, matters, listOpen } = useStore()
  const matter = matters.find((m) => m.id === at)
  const content = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const ui = useMoveUi()

  useEffect(() => {
    const items = (): HTMLElement[] => [
      ...(content.current?.querySelectorAll<HTMLElement>('[data-item]') ?? [])
    ]
    const show = (el: HTMLElement | null | undefined): void => {
      el?.focus({ preventScroll: true })
      el?.scrollIntoView({ block: 'nearest' })
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return
      const key = e.key.toLowerCase()
      if (key === 'z' && (e.metaKey || !isTyping()) && !e.shiftKey && !e.ctrlKey) {
        // 正在打字时，⌘Z 归输入框自己
        if (isTyping()) return
        e.preventDefault()
        return undo()
      }
      if (isTyping() || e.metaKey || e.ctrlKey || e.altKey) return
      const focus = document.activeElement as HTMLElement | null
      const id = focus?.dataset.item
      const inMenu = !!focus?.closest('.menu')
      if (inMenu) return
      if (key === '[') return set({ listOpen: !listOpen })
      if (key === 'arrowdown' || key === 'arrowup' || key === 'j' || key === 'k') {
        const by = key === 'arrowdown' || key === 'j' ? 1 : -1
        e.preventDefault()
        if (content.current?.contains(focus)) {
          const rows = items()
          const here = focus?.closest('.m-item')?.querySelector<HTMLElement>('[data-item]')
          const i = here ? rows.indexOf(here) : by > 0 ? -1 : rows.length
          return show(rows[Math.min(rows.length - 1, Math.max(0, i + by))])
        }
        const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-matter]') ?? [])]
        const i = rows.findIndex((r) => r.dataset.matter === at)
        const next = rows[Math.min(rows.length - 1, Math.max(0, i + by))]
        if (next?.dataset.matter) goMatter(next.dataset.matter)
        return show(next)
      }
      if (focus?.dataset.matter && (key === 'enter' || key === 'arrowright')) {
        e.preventDefault()
        return show(items()[0] ?? content.current?.querySelector<HTMLElement>('textarea'))
      }
      if (!id) return
      if (key === 'arrowleft') {
        e.preventDefault()
        return show(list.current?.querySelector<HTMLElement>(`[data-matter="${at}"]`))
      }
      const task = find(id)
      if (!task || !focus) return
      if (key === 'escape' && focus.getAttribute('aria-expanded') === 'true')
        return toggle(task, false)
      if (runKey(task, key, focus, ui)) e.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [at, listOpen, ui])

  return (
    <>
      {listOpen && (
        <div ref={list} className="m-list-wrap">
          <List />
        </div>
      )}
      <div ref={content} className="m-content" key={at}>
        {matter ? <MatterPage matter={matter} /> : <Inbox />}
      </div>
    </>
  )
}

export function MattersPage(): JSX.Element {
  return (
    <MoveUiProvider>
      <Screen />
    </MoveUiProvider>
  )
}
