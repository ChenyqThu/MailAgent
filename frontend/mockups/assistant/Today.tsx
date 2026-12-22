import { Check, ChevronDown, ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState, type JSX, type ReactNode, type Ref } from 'react'
import { JARVIS } from './agents'
import { Bot } from './Bot'
import { ProductCard, Reveal } from './Card'
import { UPCOMING, type Task } from './data'
import { UndoLines } from './Notices'
import {
  agentOf,
  aside,
  flip,
  isTyping,
  jarvisState,
  justArrived,
  openTask,
  primary,
  setHandled,
  stepText,
  undo,
  useNow,
  useStore,
  type Motion
} from './store'

const Section = ({ children, name }: { children: ReactNode; name: string }): JSX.Element => (
  <motion.section layout="position" className="sec" aria-label={name}>
    {children}
  </motion.section>
)

function Header(): JSX.Element {
  const s = useStore()
  const [open, setOpen] = useState(false)
  const asks = s.tasks.filter((t) => s.deck.includes(t.id) && t.product?.kind === 'ask').length
  const ready = s.deck.length - asks
  const doing = s.tasks.filter((t) => t.group === 'doing').length
  const empty = s.deck.length === 0
  const asleep = empty && doing === 0 && !s.flash
  const title = empty
    ? '没有要你处理的'
    : [ready > 0 && `准备好了 ${ready} 件`, asks > 0 && `${asks} 件等你点头`]
        .filter(Boolean)
        .join('，')
  return (
    <motion.header layout="position" className="a-head">
      <Bot
        look={asleep ? { ...JARVIS.look, expression: 'sleepy' } : JARVIS.look}
        state={jarvisState(s)}
        size={empty ? 48 : 56}
        live
        follow={!asleep}
      />
      <div className="grow">
        <h1>{title}</h1>
        {empty ? (
          <p className="s f2">{doing > 0 ? `Jarvis 还在做 ${doing} 件` : '有新的事会出现在这里'}</p>
        ) : (
          <p className="s f2">
            从昨晚 18:00 起，看了 {s.seen.mail} 封邮件、{s.seen.teams} 个 Teams 会话和今天 4 场会
            <button className="lnk a-more" aria-expanded={open} onClick={() => setOpen(!open)}>
              看了什么
              <ChevronDown size={14} className="a-chev" />
            </button>
          </p>
        )}
        <Reveal open={open && !empty}>
          <dl className="a-seen s">
            <dt>邮件</dt>
            <dd>19 封不用你管：系统通知 11，仅供参考 6，已完结 2</dd>
            <dt>Teams</dt>
            <dd>7 个会话不用你管：没有提到你，也没有新的决定</dd>
            <dt>日程</dt>
            <dd>2 场已经开完，纪要发了；下午 2 场，材料由我准备</dd>
          </dl>
        </Reveal>
      </div>
    </motion.header>
  )
}

const LEAVE: Record<Motion, { x?: number; y?: number; scale?: number }> = {
  send: { y: -20 },
  aside: { x: 40 },
  next: { x: -24 },
  prev: { x: 24 },
  arrive: { scale: 0.97 },
  back: { scale: 0.97 }
}
const ENTER: Record<Motion, { x?: number; y?: number; scale?: number }> = {
  send: { scale: 0.97, y: 8 },
  aside: { scale: 0.97, y: 8 },
  next: { x: 24 },
  prev: { x: -24 },
  arrive: { y: 12 },
  back: { y: -20 }
}
const card = {
  enter: (m: Motion) => ({ opacity: 0, ...ENTER[m] }),
  show: { opacity: 1, x: 0, y: 0, scale: 1 },
  leave: (m: Motion) => ({ opacity: 0, ...LEAVE[m], transition: { duration: 0.18 } })
}

function DeckCard({
  task,
  from,
  ref
}: {
  task: Task
  from: Motion
  ref?: Ref<HTMLElement>
}): JSX.Element {
  return (
    <motion.article
      ref={ref}
      layoutId={`today-${task.id}`}
      className="a-card"
      style={{ borderRadius: 12 }}
      aria-label={task.title}
      custom={from}
      variants={card}
      initial="enter"
      animate="show"
      exit="leave"
    >
      <motion.div layout="position">
        <ProductCard task={task} />
      </motion.div>
    </motion.article>
  )
}

function Deck(): JSX.Element | null {
  const { deck, cur, motion: from, tasks } = useStore()
  const task = tasks.find((t) => t.id === deck[cur])
  if (!task) return null
  return (
    <Section name="需要你">
      <div className="flex a-sech">
        <h2>需要你</h2>
        {deck.length > 1 && (
          <div className="flex a-pager">
            <button className="ib sm" aria-label="上一张" title="K" onClick={() => flip(-1)}>
              <ChevronLeft size={16} />
            </button>
            <button className="ib sm" aria-label="下一张" title="J" onClick={() => flip(1)}>
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>
      <div className="a-deck" data-behind={Math.min(2, deck.length - 1)}>
        <AnimatePresence mode="popLayout" initial={false} custom={from}>
          <DeckCard key={task.id} task={task} from={from} />
        </AnimatePresence>
      </div>
    </Section>
  )
}

export function elapsed(from: number | undefined, now: number): string {
  const s = Math.max(0, Math.floor((now - (from ?? now)) / 1000))
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`
}

function Doing(): JSX.Element | null {
  const { tasks } = useStore()
  const now = useNow()
  const doing = tasks.filter((t) => t.group === 'doing')
  if (doing.length === 0) return null
  return (
    <Section name="正在做">
      <h2>正在做</h2>
      {doing.map((t, i) => (
        <motion.button
          key={t.id}
          layoutId={`today-${t.id}`}
          className="a-doing"
          style={{ borderRadius: 12 }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          onClick={() => openTask(t.id)}
        >
          <motion.span layout="position" className="a-doing-in">
            <Bot look={agentOf(t.owner).look} state={t.bot} size={20} live={i < 2} />
            <span className="grow">
              <span className="cut a-line">{t.title}</span>
              {t.trail ? (
                <span className="a-trail xs">
                  {t.steps.length === 0 && <span className="f3">刚看到</span>}
                  {t.steps.map((st) => (
                    <motion.span
                      key={st.id}
                      className={st.state === 'done' ? 'f3' : 'f2'}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                    >
                      {st.state === 'done' ? (
                        <Check size={12} />
                      ) : (
                        <LoaderCircle size={12} className="a-spin" />
                      )}
                      {st.text}
                    </motion.span>
                  ))}
                </span>
              ) : (
                <motion.span
                  key={stepText(t, now)}
                  className="cut a-line xs f3"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                >
                  {stepText(t, now)}
                </motion.span>
              )}
            </span>
            <span className="xs f3">{elapsed(t.startedAt, now)}</span>
          </motion.span>
        </motion.button>
      ))}
    </Section>
  )
}

function Handled(): JSX.Element {
  const { handled } = useStore()
  const [open, setOpen] = useState(false)
  const undone = handled.filter((h) => h.undone).length
  const final = handled.filter((h) => h.final).length
  const note = undone
    ? `撤销了 ${undone} 件`
    : final
      ? `${handled.length - final} 件能撤销`
      : '都能撤销'
  return (
    <Section name="已替你做的">
      <h2>已替你做的</h2>
      <button className="disc a-disc" aria-expanded={open} onClick={() => setOpen(!open)}>
        今天 {handled.length} 件，{note}
        <ChevronDown size={14} className="a-chev" />
      </button>
      <Reveal open={open}>
        <ul className="a-handled s">
          {handled.map((h) => (
            <li key={h.id}>
              <span className={h.undone ? 'grow done' : 'grow'}>{h.text}</span>
              {!h.final && (
                <button
                  className="lnk"
                  aria-label={`${h.undone ? '恢复' : '撤销'}：${h.text}`}
                  onClick={() => setHandled(h.id, !h.undone)}
                >
                  {h.undone ? '恢复' : '撤销'}
                </button>
              )}
            </li>
          ))}
        </ul>
      </Reveal>
    </Section>
  )
}

function Upcoming(): JSX.Element {
  return (
    <Section name="接下来">
      <h2>接下来</h2>
      <ul className="a-next s">
        {UPCOMING.map((u) => (
          <li key={u.time}>
            <span className="f3">{u.time}</span>
            <span>{u.text}</span>
            <span className="f3">{u.note}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function Today(): JSX.Element {
  const { deck, cur, tasks, motion: from } = useStore()
  const front = tasks.find((t) => t.id === deck[cur])
  const scroller = useRef<HTMLDivElement>(null)

  // 自己翻到的卡要看得见；自动进来的卡不动滚动位置
  useEffect(() => {
    if (from !== 'arrive') scroller.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }, [front?.id, from])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (isTyping() || e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey)
        return
      const key = e.key.toLowerCase()
      if (key === 'z') undo()
      else if (key === 'j') flip(1)
      else if (key === 'k') flip(-1)
      else if (key === 's' && front) aside(front.id)
      else if (key === 'enter' && front) {
        // 焦点在某个按钮上时，回车归那个按钮
        if (document.activeElement instanceof HTMLButtonElement || e.repeat || justArrived()) return
        primary(front.id)
      } else return
      e.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [front])

  return (
    <div className="a-col">
      <UndoLines />
      <motion.div layoutScroll className="main" ref={scroller}>
        <div className="pg a-today">
          <Header />
          <Deck />
          <Doing />
          <Handled />
          <Upcoming />
        </div>
      </motion.div>
    </div>
  )
}
