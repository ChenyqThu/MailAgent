import { ChevronRight, Plus } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState, type JSX } from 'react'
import { JARVIS } from './agents'
import { Bot } from './Bot'
import { Reveal } from './Card'
import { INBOX } from './matterData'
import {
  complete,
  createWith,
  declineTopic,
  giveAll,
  isOpenTask,
  openIds,
  proposal,
  quickAdd,
  snooze
} from './matterStore'
import { focusAfter, useMoveUi } from './MoveUi'
import { UndoLines } from './Notices'
import { useNow, useStore } from './store'
import { Fold, TaskItem } from './TaskItem'

/** 快速添加：回车就建，焦点留在框里；⌘回车直接交给助手 */
export function QuickAdd({
  matter,
  placeholder,
  quiet
}: {
  matter: string
  placeholder: string
  quiet?: boolean
}): JSX.Element {
  const [text, setText] = useState('')
  const add = (give: boolean): void => {
    if (!text.trim()) return
    quickAdd(text, matter, give)
    setText('')
  }
  return (
    <div className="m-add" data-quiet={quiet}>
      <Plus size={16} aria-hidden />
      <textarea
        id={quiet ? undefined : 'm-quick'}
        rows={1}
        aria-label={placeholder}
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            add(e.metaKey || e.ctrlKey)
          } else if (e.key === 'Escape') {
            if (text) setText('')
            else e.currentTarget.blur()
          }
        }}
      />
      {text.trim() && (
        <button className="lnk xs" onClick={() => add(true)}>
          交给 Jarvis <kbd>⌘↩</kbd>
        </button>
      )}
    </div>
  )
}

function Bulk({ ids, clear }: { ids: string[]; clear: () => void }): JSX.Element {
  const ui = useMoveUi()
  const none = ids.length === 0
  const run = (action: (ids: string[]) => void) => (): void => {
    action(ids)
    clear()
  }
  return (
    <motion.div
      className="m-bulk s"
      role="toolbar"
      aria-label="选中的任务"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.18 }}
    >
      <span className="m-bulk-n">{none ? '点任务来选' : `选了 ${ids.length} 件`}</span>
      <button
        className="btn sm pri"
        disabled={none}
        onClick={(e) => {
          const next = focusAfter(ids)
          ui.pick(ids, e.currentTarget, () => {
            clear()
            next()
          })
        }}
      >
        归到事项
      </button>
      <button className="btn sm quiet" disabled={none} onClick={run(giveAll)}>
        交给 Jarvis
      </button>
      <button className="btn sm quiet" disabled={none} onClick={run(snooze)}>
        稍后
      </button>
      <button className="btn sm quiet" disabled={none} onClick={run(complete)}>
        做完
      </button>
      <button className="btn sm quiet" title="Esc" onClick={clear}>
        取消
      </button>
    </motion.div>
  )
}

export function Inbox(): JSX.Element {
  const { tasks, opened, dismissed } = useStore()
  const now = useNow()
  const [on, setOn] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [hint, setHint] = useState(false)
  const [more, setMore] = useState<string[]>([])
  const last = useRef<string | null>(null)

  const mine = tasks.filter((t) => t.matter === INBOX)
  const open = mine.filter((t) => isOpenTask(t) && t.group !== 'later')
  const later = mine.filter((t) => t.group === 'later')
  const done = mine.filter((t) => t.group === 'done')
  const expanded = openIds(mine, opened, false)
  const offer = proposal(tasks, dismissed)
  // 选中的任务可能已经被挪走或做完
  const chosen = picked.filter((id) => mine.some((t) => t.id === id && isOpenTask(t)))

  const clear = (): void => {
    setOn(false)
    setPicked([])
  }
  const pick = (id: string, range: boolean): void => {
    const order = [...open, ...(more.includes('later') ? later : [])].map((t) => t.id)
    const from = order.indexOf(last.current ?? '')
    const to = order.indexOf(id)
    if (to < 0) return
    setOn(true)
    setPicked(
      range && from >= 0
        ? [...new Set([...chosen, ...order.slice(Math.min(from, to), Math.max(from, to) + 1)])]
        : chosen.includes(id)
          ? chosen.filter((p) => p !== id)
          : [...chosen, id]
    )
    last.current = id
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && on) clear()
      else if (e.key.toLowerCase() === 'x' && !e.metaKey && !e.ctrlKey) {
        const id = (document.activeElement as HTMLElement | null)?.dataset.item
        if (id) pick(id, false)
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const item = (t: (typeof mine)[number]): JSX.Element => (
    <Fold key={t.id} x={-28}>
      <TaskItem
        task={t}
        now={now}
        open={expanded.includes(t.id)}
        dim={hint && offer?.ids.includes(t.id)}
        picking={isOpenTask(t) ? { on, picked: chosen, pick } : undefined}
      />
    </Fold>
  )
  const folded = (id: string, name: string, list: typeof mine): JSX.Element | null =>
    list.length > 0 ? (
      <section aria-label={name}>
        <button
          className="a-gh xs f3"
          aria-expanded={more.includes(id)}
          onClick={() => setMore(more.includes(id) ? more.filter((m) => m !== id) : [...more, id])}
        >
          {name} <span>{list.length}</span>
          <ChevronRight size={12} className="a-turn" />
        </button>
        <Reveal open={more.includes(id)}>
          <AnimatePresence initial={false}>{list.map(item)}</AnimatePresence>
        </Reveal>
      </section>
    ) : null

  return (
    <div className="m-col">
      <div className="m-bar">
        <UndoLines />
        {open.length > 1 && !on && (
          <button className="btn sm quiet" onClick={() => setOn(true)}>
            多选
          </button>
        )}
      </div>
      <div className="m-scroll">
        <div className="m-page">
          <h1>{INBOX}</h1>
          <QuickAdd matter={INBOX} placeholder="写一件事，回车就记下" />
          <AnimatePresence initial={false}>
            {offer && !on && (
              <Fold key={offer.name}>
                <div
                  className="m-offer s"
                  role="status"
                  onMouseEnter={() => setHint(true)}
                  onMouseLeave={() => setHint(false)}
                >
                  <Bot look={JARVIS.look} size={20} />
                  <span className="grow">
                    {offer.ids.length} 个任务都和{offer.name}有关，建成一个事项？
                  </span>
                  <button
                    className="btn sm"
                    onClick={() => {
                      setHint(false)
                      createWith(offer.name, offer.ids)
                    }}
                  >
                    建事项并移过去
                  </button>
                  <button
                    className="btn sm quiet"
                    onClick={() => {
                      setHint(false)
                      declineTopic(offer.name)
                    }}
                  >
                    不用
                  </button>
                </div>
              </Fold>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {open.map(item)}
            {open.length === 0 && (
              <Fold key="empty">
                <div className="m-empty">
                  <Bot
                    look={{ ...JARVIS.look, expression: 'sleepy' }}
                    state="resting"
                    size={72}
                    live
                  />
                  <p className="f2">都有着落了</p>
                </div>
              </Fold>
            )}
          </AnimatePresence>
          {folded('later', '稍后', later)}
          {folded('done', '已完成', done)}
        </div>
      </div>
      <AnimatePresence>{on && <Bulk key="bulk" ids={chosen} clear={clear} />}</AnimatePresence>
    </div>
  )
}
