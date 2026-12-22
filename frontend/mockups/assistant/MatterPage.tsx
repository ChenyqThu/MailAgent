import { ArrowUp, ChevronRight, Ellipsis, MessageCircle, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { Bot } from './Bot'
import { SOURCE_ICON } from './Card'
import type { Task } from './data'
import { QuickAdd } from './Inbox'
import type { Matter } from './matterData'
import {
  closeMatter,
  editLines,
  forget,
  openIds,
  renameMatter,
  reopenMatter,
  talk
} from './matterStore'
import { UndoLines } from './Notices'
import {
  agentOf,
  find,
  nextId,
  openInMatter,
  patchMatter,
  set,
  useNow,
  useStore,
  type Side,
  type Tab
} from './store'
import { Fold, TaskItem } from './TaskItem'
import type { BotState } from './types'

const NOT_IN_DEMO = 'demo 里没有做'

const GROUPS: { id: Task['group']; name: string; folded?: boolean }[] = [
  { id: 'need', name: '需要你' },
  { id: 'doing', name: '助手在做' },
  { id: 'next', name: '接下来' },
  { id: 'wait', name: '等别人' },
  { id: 'later', name: '稍后', folded: true },
  { id: 'done', name: '已完成', folded: true }
]

export function useWide(): boolean {
  const query = '(min-width: 1180px)'
  const [wide, setWide] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const on = (): void => setWide(media.matches)
    media.addEventListener('change', on)
    return () => media.removeEventListener('change', on)
  }, [])
  return wide
}

/** 主助手在这个事项里的状态，和列表里的头像用同一个 */
export function matterBot(tasks: Task[]): { state: BotState; agent?: string } {
  const doing = tasks.find((t) => t.group === 'doing')
  if (doing) return { state: doing.bot ?? 'running', agent: doing.owner }
  return { state: tasks.some((t) => t.group === 'need') ? 'waiting' : 'resting' }
}

// ---- 任务 ----

function TaskList({ matter, tasks }: { matter: Matter; tasks: Task[] }): JSX.Element {
  const { opened } = useStore()
  const now = useNow()
  const [shown, setShown] = useState<string[]>([])
  const expanded = openIds(tasks, opened, true)

  return (
    <div className="m-groups">
      <AnimatePresence initial={false}>
        {GROUPS.flatMap(({ id, name, folded }) => {
          const list = tasks.filter((t) => t.group === id)
          if (list.length === 0 && id !== 'next') return []
          const closed = folded && !shown.includes(id)
          const head =
            list.length === 0 ? null : (
              <Fold key={`h-${id}`}>
                {folded ? (
                  <button
                    className="a-gh xs f3"
                    aria-expanded={!closed}
                    onClick={() =>
                      setShown(closed ? [...shown, id] : shown.filter((s) => s !== id))
                    }
                  >
                    {name} <span>{list.length}</span>
                    <ChevronRight size={12} className="a-turn" />
                  </button>
                ) : (
                  <h2 className="a-gh xs f3">
                    {name} <span className={id === 'need' ? 'acc' : undefined}>{list.length}</span>
                  </h2>
                )}
              </Fold>
            )
          return [
            head,
            ...(closed ? [] : list).map((t) => (
              <Fold key={`${id}-${t.id}`}>
                <TaskItem task={t} now={now} open={expanded.includes(t.id)} />
              </Fold>
            )),
            id === 'next' ? (
              <Fold key="add">
                <QuickAdd matter={matter.name} placeholder="加一件" quiet />
              </Fold>
            ) : null
          ].filter((x) => x !== null)
        })}
      </AnimatePresence>
    </div>
  )
}

// ---- 对话 ----

function Chat({ matter }: { matter: Matter }): JSX.Element {
  const { about, replying, tasks } = useStore()
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const agent = agentOf(matter.agent)
  const target = tasks.find(
    (t) => t.id === about[matter.name] && t.matter === matter.name && t.group !== 'done'
  )
  const busy = replying === matter.id
  useLayoutEffect(() => {
    const box = end.current
    box?.scrollTo({ top: box.scrollHeight })
  }, [matter.chat.length, busy])

  const send = (line = text): void => {
    if (!line.trim()) return
    talk(matter.id, line.trim())
    setText('')
  }
  const tips = target
    ? target.owner === 'me'
      ? ['这件你去办']
      : target.product?.kind === 'reply' && target.group === 'need'
        ? ['语气随意一点']
        : []
    : matter.chat.length < 2
      ? ['现在怎么样了']
      : []

  return (
    <>
      <div className="m-chat s" ref={end} aria-live="polite">
        <div className="m-chat-in">
          {matter.chat.length === 0 && !busy && (
            <p className="f3 m-chat-hi">要加任务、换人做、问进度，直接说。</p>
          )}
          <AnimatePresence initial={false}>
            {matter.chat.map((line) => {
              const task = line.task ? find(line.task) : undefined
              return (
                <motion.div
                  key={line.id}
                  className={line.who === 'me' ? 'm-line m-line-me' : 'm-line'}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.22 }}
                >
                  <p>{line.text}</p>
                  {task && (
                    <button className="m-ref xs" onClick={() => openInMatter(task.id)}>
                      <span className="cut">{task.title}</span>
                      <ChevronRight size={12} />
                    </button>
                  )}
                </motion.div>
              )
            })}
          </AnimatePresence>
          {busy && (
            <div className="m-dots" role="status" aria-label={`${agent.name} 在回`}>
              <i />
              <i />
              <i />
            </div>
          )}
        </div>
      </div>
      <div className="m-say">
        {tips.length > 0 && !text && (
          <div className="flex m-tips">
            {tips.map((tip) => (
              <button key={tip} className="btn sm" onClick={() => send(tip)}>
                {tip}
              </button>
            ))}
          </div>
        )}
        <div className="cmp m-cmp">
          {target && (
            <span className="m-about xs f2">
              <span className="cut">{target.title}</span>
              <button
                aria-label="不说这件了"
                title="不说这件了"
                onClick={() => forget(matter.name)}
              >
                <X size={12} />
              </button>
            </span>
          )}
          <div className="m-cmp-row">
            <textarea
              id="m-talk"
              rows={1}
              aria-label={`和 ${agent.name} 说`}
              placeholder={target ? '这件怎么办' : `和 ${agent.name} 说`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send()
                } else if (e.key === 'Escape') e.currentTarget.blur()
              }}
            />
            <button
              className="ib go"
              aria-label="发出"
              title="Enter"
              disabled={!text.trim()}
              onClick={() => send()}
            >
              <ArrowUp size={16} />
            </button>
          </div>
        </div>
      </div>
    </>
  )
}

// ---- 资料、干系人、进展、助手该知道什么、运行记录 ----

const PANELS: { id: Exclude<Side, 'chat'>; name: string }[] = [
  { id: 'docs', name: '资料' },
  { id: 'people', name: '干系人' },
  { id: 'log', name: '进展' },
  { id: 'brief', name: '助手该知道什么' },
  { id: 'runs', name: '运行记录' }
]
const NOTHING: Record<Exclude<Side, 'chat'>, string> = {
  docs: '还没有资料',
  people: '还没有干系人',
  log: '还没有进展',
  brief: '还没写',
  runs: '还没运行过'
}

function AddLine({ hint, add }: { hint: string; add: (text: string) => void }): JSX.Element {
  const [text, setText] = useState('')
  return (
    <input
      className="in"
      aria-label={hint}
      placeholder={hint}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (!text.trim()) return
        add(text.trim())
        setText('')
      }}
    />
  )
}

function Panel({ matter, id }: { matter: Matter; id: Exclude<Side, 'chat'> }): JSX.Element {
  const empty = matter[id].length === 0 && <p className="s f3">{NOTHING[id]}</p>
  if (id === 'docs')
    return (
      <>
        {empty}
        <ul className="m-list s">
          {matter.docs.map((d) => {
            const Icon = SOURCE_ICON[d.source]
            return (
              <li key={d.title}>
                <Icon size={14} />
                <span className="grow">{d.title}</span>
                <span className="f3 xs">{d.note}</span>
              </li>
            )
          })}
        </ul>
      </>
    )
  if (id === 'people')
    return (
      <>
        {empty}
        <ul className="m-list s">
          {matter.people.map((p) => (
            <li key={p.name}>
              <span className="grow">
                {p.name} <span className="f3">{p.role}</span>
              </span>
              <span className="f3 xs">{p.note}</span>
            </li>
          ))}
        </ul>
      </>
    )
  if (id === 'brief')
    return (
      <>
        <ul className="m-list s">
          {matter.brief.map((b) => (
            <li key={b}>
              <span className="grow">{b}</span>
              <button
                className="lnk xs m-del"
                aria-label={`删掉：${b}`}
                onClick={() =>
                  editLines(matter.name, 'brief', (m) => m.brief.filter((x) => x !== b))
                }
              >
                删掉
              </button>
            </li>
          ))}
        </ul>
        <AddLine
          hint="写一条，做事时会照着来"
          add={(text) =>
            editLines(matter.name, 'brief', (m) => [...m.brief.filter((b) => b !== text), text])
          }
        />
      </>
    )
  return (
    <>
      {id === 'log' && (
        <AddLine
          hint="记一条进展"
          add={(text) =>
            editLines(matter.name, 'log', (m) => [
              { id: nextId('log'), time: '刚刚', text },
              ...m.log
            ])
          }
        />
      )}
      {empty}
      <ul className="m-list m-timed s">
        {matter[id].map((l) => (
          <li key={l.id}>
            <span className="f3 xs">{l.time}</span>
            <span className="grow">{l.text}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

// ---- 头部 ----

type Field = 'name' | 'goal' | 'due'
const FIELD: Record<Field, string> = { name: '事项名称', goal: '想做到什么', due: '哪天截止' }

function Edit({
  matter,
  field,
  close
}: {
  matter: Matter
  field: Field
  close: () => void
}): JSX.Element {
  const [text, setText] = useState(matter[field] ?? '')
  const save = (): void => {
    const value = text.trim()
    if (field === 'name') renameMatter(matter.id, value)
    else patchMatter(matter.name, { [field]: value || undefined })
    close()
  }
  return (
    <input
      autoFocus
      className={field === 'name' ? 'm-edit m-edit-name' : 'm-edit s'}
      aria-label={FIELD[field]}
      placeholder={FIELD[field]}
      value={text}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') save()
        else if (e.key === 'Escape') {
          e.stopPropagation()
          close()
        }
      }}
    />
  )
}

function Head({
  matter,
  editing,
  setEditing
}: {
  matter: Matter
  editing: Field | null
  setEditing: (f: Field | null) => void
}): JSX.Element {
  const close = (): void => setEditing(null)
  const fact = (field: 'goal' | 'due', label: string): ReactNode =>
    editing === field ? (
      <Edit matter={matter} field={field} close={close} />
    ) : (
      matter[field] && (
        <button className="m-fact" title="点一下修改" onClick={() => setEditing(field)}>
          <span className="f3">{label}</span> {matter[field]}
        </button>
      )
    )
  const goal = fact('goal', '目标')
  const due = fact('due', '截止')
  return (
    <header className="m-headline">
      {editing === 'name' ? (
        <Edit matter={matter} field="name" close={close} />
      ) : (
        <h1>{matter.name}</h1>
      )}
      {matter.state && <p className="f2">{matter.state}</p>}
      {(goal || due) && (
        <div className="m-facts s">
          {goal}
          {due}
        </div>
      )}
    </header>
  )
}

function More({ matter, edit }: { matter: Matter; edit: (f: Field) => void }): JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLElement>('.menu button')?.focus()
    const away = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    addEventListener('mousedown', away)
    return () => removeEventListener('mousedown', away)
  }, [open])
  const item = (name: string, run?: () => void): JSX.Element => (
    <button
      role="menuitem"
      aria-disabled={!run}
      title={run ? undefined : NOT_IN_DEMO}
      onClick={() => {
        if (!run) return
        setOpen(false)
        run()
      }}
    >
      {name}
    </button>
  )
  return (
    <div
      ref={box}
      className="a-bell"
      onKeyDown={(e) => {
        if (!open) return
        const items = [...(box.current?.querySelectorAll<HTMLElement>('.menu button') ?? [])]
        const at = items.indexOf(document.activeElement as HTMLElement)
        if (e.key === 'Escape') {
          setOpen(false)
          box.current?.querySelector('button')?.focus()
        } else if (e.key === 'ArrowDown') items[(at + 1) % items.length]?.focus()
        else if (e.key === 'ArrowUp') items[(at - 1 + items.length) % items.length]?.focus()
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <button
        className="ib"
        aria-label="更多"
        title="更多"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={16} />
      </button>
      {open && (
        <div className="menu m-menu" role="menu">
          {item('改名', () => edit('name'))}
          {item(matter.goal ? '改目标' : '写个目标', () => edit('goal'))}
          {item(matter.due ? '改截止时间' : '定个截止时间', () => edit('due'))}
          <hr />
          {item('优先级和标签')}
          {item('什么时候自动看一遍')}
          {item('关联别的事项')}
          <hr />
          {!matter.done && item('标为完成', () => closeMatter(matter.name, 'done'))}
          {item('归档', () => closeMatter(matter.name, 'archived'))}
          {item('移到废纸篓')}
        </div>
      )}
    </div>
  )
}

// ---- 两种布局 ----

export function MatterPage({ matter }: { matter: Matter }): JSX.Element {
  const { tasks, layout, side, tab, chatOpen } = useStore()
  const wide = useWide()
  const still = useReducedMotion()
  const [editing, setEditing] = useState<Field | null>(null)
  // 窗口窄时右侧那一列浮在上面，默认收起
  const [peek, setPeek] = useState(false)
  const mine = tasks.filter((t) => t.matter === matter.name)
  const need = mine.filter((t) => t.group === 'need').length
  const agent = agentOf(matter.agent)
  const bot = matterBot(mine)
  const split = layout === 'split'
  const shown = split && (wide ? chatOpen : peek)

  const showSide = (next: Side): void => {
    set({ side: next, ...(wide && { chatOpen: true }) })
    if (!wide) setPeek(true)
  }
  const hideSide = (): void => {
    // 从资料回来先回到对话，再点才收起
    if (side !== 'chat' && wide) set({ side: 'chat' })
    else if (wide) set({ chatOpen: false })
    else {
      setPeek(false)
      set({ side: 'chat' })
    }
  }

  const head = <Head matter={matter} editing={editing} setEditing={setEditing} />
  const links = (
    <nav className="m-links s" aria-label="这个事项的其他内容">
      {PANELS.map((p) => (
        <button
          key={p.id}
          aria-pressed={shown && side === p.id}
          onClick={() => (shown && side === p.id ? hideSide() : showSide(p.id))}
        >
          {p.name}
          {matter[p.id].length > 0 && p.id !== 'brief' && (
            <span className="f3"> {matter[p.id].length}</span>
          )}
        </button>
      ))}
    </nav>
  )
  const sideName = PANELS.find((p) => p.id === side)?.name ?? agent.name
  const tabs: [Tab, string][] = [
    ['tasks', '任务'],
    ['chat', '对话'],
    ['docs', '资料']
  ]

  return (
    <>
      <div className="m-col">
        <div className="m-bar">
          <UndoLines />
          {matter.done ? (
            <button className="btn sm quiet" onClick={() => reopenMatter(matter)}>
              重新打开
            </button>
          ) : (
            (matter.goal || matter.due) && (
              <button className="btn sm quiet" onClick={() => closeMatter(matter.name, 'done')}>
                标为完成
              </button>
            )
          )}
          <More matter={matter} edit={setEditing} />
          {split && !shown && (
            <button
              className="ib"
              aria-label="打开对话"
              title="打开对话"
              onClick={() => showSide('chat')}
            >
              <MessageCircle size={16} />
            </button>
          )}
        </div>
        {split ? (
          <div className="m-scroll">
            <div className="m-page">
              {head}
              {links}
              <TaskList matter={matter} tasks={mine} />
            </div>
          </div>
        ) : (
          <>
            <div className="m-page m-page-top">
              {head}
              <div className="utabs m-tabs" role="tablist">
                {tabs.map(([id, name]) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={tab === id}
                    aria-pressed={tab === id}
                    onClick={() => set({ tab: id })}
                  >
                    {name}
                    {id === 'tasks' && need > 0 && <span className="acc"> {need}</span>}
                  </button>
                ))}
              </div>
            </div>
            {tab === 'tasks' && (
              <div className="m-scroll">
                <div className="m-page">
                  <TaskList matter={matter} tasks={mine} />
                </div>
              </div>
            )}
            {tab === 'chat' && (
              <div className="m-chat-tab">
                <Chat matter={matter} />
              </div>
            )}
            {tab === 'docs' && (
              <div className="m-scroll">
                <div className="m-page m-docs">
                  {PANELS.map((p) => (
                    <section key={p.id} className="m-sec" aria-label={p.name}>
                      <h2>{p.name}</h2>
                      <Panel matter={matter} id={p.id} />
                    </section>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
      <AnimatePresence initial={false}>
        {shown && (
          <motion.aside
            key="side"
            className="m-side"
            data-float={!wide}
            aria-label={side === 'chat' ? '对话' : sideName}
            initial={wide ? { width: 0 } : { opacity: 0, x: 24 }}
            animate={wide ? { width: 348 } : { opacity: 1, x: 0 }}
            exit={wide ? { width: 0 } : { opacity: 0, x: 24 }}
            transition={{ duration: still ? 0 : 0.22, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="m-side-in">
              <div className="m-side-head">
                {side === 'chat' && (
                  <Bot
                    look={agent.look}
                    state={bot.agent && bot.agent !== matter.agent ? 'resting' : bot.state}
                    size={24}
                    live
                  />
                )}
                <span className="b grow">{sideName}</span>
                <button
                  className="ib"
                  aria-label={side === 'chat' ? '收起对话' : `关闭${sideName}`}
                  title={side === 'chat' ? '收起对话' : '关闭'}
                  onClick={hideSide}
                >
                  <X size={16} />
                </button>
              </div>
              {side === 'chat' ? (
                <Chat matter={matter} />
              ) : (
                <div className="m-side-body">
                  <Panel matter={matter} id={side} />
                </div>
              )}
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  )
}
