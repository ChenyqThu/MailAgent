import { ArrowUp, Check, ChevronDown, ChevronRight, Circle, LoaderCircle } from 'lucide-react'
import { LayoutGroup, motion } from 'motion/react'
import { useEffect, useRef, useState, type JSX } from 'react'
import { Bot } from './Bot'
import { EvidenceList, Me, ProductCard, SOURCE_ICON } from './Card'
import type { Source, Step, Task } from './data'
import { INBOX } from './matterData'
import { UndoLines } from './Notices'
import {
  addTask,
  agentOf,
  GROUPS,
  handOver,
  isTyping,
  say,
  select,
  simulate,
  stepText,
  takeOver,
  undo,
  useNow,
  useStore
} from './store'

type Filter = 'all' | 'me' | 'bot'
type GroupBy = 'state' | 'matter' | 'source'

const FILTERS: [Filter, string][] = [
  ['all', '全部'],
  ['me', '我的'],
  ['bot', '助手的']
]
const GROUP_BY: [GroupBy, string][] = [
  ['state', '按状态'],
  ['matter', '按事项'],
  ['source', '按来源']
]
const SOURCES: [Source, string][] = [
  ['mail', '邮件'],
  ['teams', 'Teams'],
  ['calendar', '日程'],
  ['me', '自己写的']
]
export const sourceName = (source: Source): string =>
  SOURCES.find(([id]) => id === source)?.[1] ?? ''

interface Bucket {
  id: string
  name: string
  tasks: Task[]
}

function bucketsOf(tasks: Task[], by: GroupBy): Bucket[] {
  const order = [...tasks].sort(
    (a, b) => GROUPS.findIndex((g) => g.id === a.group) - GROUPS.findIndex((g) => g.id === b.group)
  )
  const keys: [string, string][] =
    by === 'state'
      ? GROUPS.map((g) => [g.id, g.name])
      : by === 'source'
        ? SOURCES
        : [...new Set([INBOX, ...order.map((t) => t.matter)])].map((m) => [m, m])
  const keyOf = (t: Task): string =>
    by === 'state' ? t.group : by === 'source' ? t.source : t.matter
  return keys
    .map(([id, name]) => ({ id, name, tasks: order.filter((t) => keyOf(t) === id) }))
    .filter((b) => b.tasks.length > 0)
}

const nowText = (task: Task, now: number): string =>
  task.group === 'doing' ? stepText(task, now) : task.now

function Row({ task, now, current }: { task: Task; now: number; current: boolean }): JSX.Element {
  const mine = task.owner === 'me'
  const swap = task.group === 'next' || task.group === 'later' || task.group === 'doing'
  return (
    <motion.div
      layoutId={`row-${task.id}`}
      layout="position"
      className="a-row"
      data-current={current}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <button
        className="a-row-main"
        aria-current={current || undefined}
        data-row={task.id}
        onClick={() => select(task.id)}
      >
        {mine ? (
          <Me />
        ) : (
          <Bot
            look={agentOf(task.owner).look}
            state={
              task.group === 'doing' ? task.bot : task.group === 'need' ? 'waiting' : 'resting'
            }
            size={20}
          />
        )}
        <span className="grow">
          <span className="flex">
            <span className={task.group === 'done' ? 'cut grow f2' : 'cut grow'}>{task.title}</span>
            <span className="xs f3 a-time">{task.time}</span>
          </span>
          <span className="cut a-line xs f3">
            {task.matter} · {sourceName(task.source)} · {nowText(task, now)}
          </span>
        </span>
      </button>
      {swap && (
        <button
          className="btn a-swap xs"
          aria-label={`${mine ? '交给 Jarvis' : '我来做'}：${task.title}`}
          onClick={() => (mine ? handOver(task.id) : takeOver(task.id))}
        >
          {mine ? '交给 Jarvis' : '我来做'}
        </button>
      )}
    </motion.div>
  )
}

export function StepRow({ step, now }: { step: Step; now: number }): JSX.Element {
  const line = step.state === 'doing' && step.lines?.[Math.floor(now / 3000) % step.lines.length]
  return (
    <motion.li
      layout="position"
      className={step.state === 'todo' ? 'f3' : undefined}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
    >
      {step.state === 'done' ? (
        <Check size={14} aria-label="完成" />
      ) : step.state === 'doing' ? (
        <LoaderCircle size={14} className="a-spin" aria-label="进行中" />
      ) : (
        <Circle size={14} aria-label="未开始" />
      )}
      <span>{step.text}</span>
      {line && <span className="f3 cut">{line}</span>}
    </motion.li>
  )
}

export function Waiting({ task }: { task: Task }): JSX.Element | null {
  const wait = task.wait
  if (!wait || task.group !== 'wait') return null
  if (wait.days === 0)
    return (
      <p className="a-wait">
        刚催过 {wait.who}。再过 {wait.auto} 天没回，会再写一封给你看。
      </p>
    )
  return (
    <div className="a-wait">
      <p>
        在等 {wait.who}，{wait.days} 天了。到第 {wait.auto} 天会自动写好催办给你看。
      </p>
      <button className="btn pri" onClick={() => simulate(wait.sim, true)}>
        现在就催
      </button>
    </div>
  )
}

function Say({ id }: { id: string }): JSX.Element {
  const [text, setText] = useState('')
  const submit = (): void => {
    if (!text.trim()) return
    say(id, text.trim())
    setText('')
  }
  return (
    <div className="a-say">
      <div className="field">
        <input
          aria-label="和它说一句"
          placeholder="和它说一句"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) submit()
          }}
        />
        <button className="ib sm" aria-label="发出" disabled={!text.trim()} onClick={submit}>
          <ArrowUp size={16} />
        </button>
      </div>
    </div>
  )
}

function Detail({ task, now }: { task: Task; now: number }): JSX.Element {
  const Icon = SOURCE_ICON[task.source]
  const agent = agentOf(task.owner)
  return (
    <div className="a-detail">
      <UndoLines />
      <motion.div layoutScroll className="a-detail-scroll">
        <h1>{task.title}</h1>
        <p className="s f3 a-from">
          <Icon size={14} />
          {task.from}
          <span className="a-who">
            {task.owner === 'me' ? <Me /> : <Bot look={agent.look} size={16} />}
            {task.owner === 'me' ? '我来做' : agent.name}
          </span>
        </p>
        <Waiting task={task} />
        {task.product && (
          <motion.div
            layout="position"
            className="a-card"
            data-kind={task.product.kind}
            key={task.product.kind}
          >
            <ProductCard task={task} />
          </motion.div>
        )}
        {task.steps.length > 0 && (
          <motion.section layout="position" className="sec">
            <h2>步骤</h2>
            <ul className="a-steps s">
              {task.steps.map((s) => (
                <StepRow key={s.id} step={s} now={now} />
              ))}
            </ul>
          </motion.section>
        )}
        {/* 有成品时，依据已经在卡片的「看过」里 */}
        {!task.product && task.evidence.length > 0 && (
          <motion.section layout="position" className="sec">
            <h2>依据</h2>
            <EvidenceList items={task.evidence} />
          </motion.section>
        )}
        {task.chat.length > 0 && (
          <section className="sec a-chat s" aria-live="polite">
            {task.chat.map((c, i) => (
              <p key={i} className={c.who === 'me' ? 'a-mine' : undefined}>
                {c.who === 'bot' && <Bot look={agent.look} size={16} />}
                <span>{c.text}</span>
              </p>
            ))}
          </section>
        )}
      </motion.div>
      <Say key={task.id} id={task.id} />
    </div>
  )
}

export function Tasks(): JSX.Element {
  const { tasks, selected } = useStore()
  const now = useNow()
  const [filter, setFilter] = useState<Filter>('all')
  const [by, setBy] = useState<GroupBy>('state')
  const [showDone, setShowDone] = useState(false)
  const [text, setText] = useState('')
  const list = useRef<HTMLDivElement>(null)

  const shown = tasks.filter((t) => filter === 'all' || (t.owner === 'me') === (filter === 'me'))
  const buckets = bucketsOf(shown, by)
  const visible = buckets.flatMap((b) => (b.id === 'done' && !showDone ? [] : b.tasks))
  const current = tasks.find((t) => t.id === selected) ?? visible[0]

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (isTyping() || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key.toLowerCase() === 'z') return undo()
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      // 下拉框自己要用上下键
      if (document.activeElement instanceof HTMLSelectElement) return
      e.preventDefault()
      const at = visible.findIndex((t) => t.id === current?.id)
      const next =
        visible[Math.min(visible.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (!next) return
      select(next.id)
      const row = list.current?.querySelector<HTMLElement>(`[data-row="${next.id}"]`)
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest' })
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  return (
    <>
      <div className="a-list">
        <div className="a-list-head">
          <div className="field">
            <input
              id="new-task"
              aria-label="写一件事，回车交给 Jarvis"
              placeholder="写一件事，回车交给 Jarvis"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
                if (!text.trim()) return
                addTask(text.trim())
                setText('')
                setFilter('all')
              }}
            />
          </div>
          <div className="flex">
            <div className="seg" role="group" aria-label="筛选">
              {FILTERS.map(([id, name]) => (
                <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                  {name}
                </button>
              ))}
            </div>
            <span className="grow" />
            <label className="a-select s f2">
              <select
                aria-label="分组方式"
                value={by}
                onChange={(e) => setBy(e.target.value as GroupBy)}
              >
                {GROUP_BY.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </label>
          </div>
        </div>
        <motion.div layoutScroll className="scroll a-rows" ref={list}>
          <LayoutGroup id="tasks">
            {buckets.map((b) => {
              const closed = b.id === 'done' && !showDone
              const count = (
                <span className={b.id === 'need' ? 'acc' : undefined}>{b.tasks.length}</span>
              )
              return (
                <section key={b.id} aria-label={b.name}>
                  <motion.div layout="position">
                    {b.id === 'done' ? (
                      <button
                        className="a-gh xs f3"
                        aria-expanded={showDone}
                        onClick={() => setShowDone(!showDone)}
                      >
                        {b.name} {count}
                        <ChevronRight size={12} className="a-turn" />
                      </button>
                    ) : (
                      <h2 className="a-gh xs f3">
                        {b.name} {count}
                      </h2>
                    )}
                  </motion.div>
                  {!closed &&
                    b.tasks.map((t) => (
                      <Row key={t.id} task={t} now={now} current={t.id === current?.id} />
                    ))}
                </section>
              )
            })}
          </LayoutGroup>
          {shown.length === 0 && <p className="empty s f3">没有任务</p>}
        </motion.div>
      </div>
      {current && <Detail key={current.id} task={current} now={now} />}
    </>
  )
}
