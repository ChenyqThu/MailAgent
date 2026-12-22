import {
  ArrowLeftRight,
  CalendarDays,
  Check,
  ChevronDown,
  FileText,
  Mail,
  MessagesSquare,
  PenLine,
  type LucideIcon
} from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useState, type JSX, type ReactNode } from 'react'
import { JARVIS } from './agents'
import { Bot } from './Bot'
import type {
  ActionsProduct,
  DecideProduct,
  Evidence,
  PrepProduct,
  ReplyProduct,
  Task
} from './data'
import {
  acknowledge,
  aside,
  begin,
  createActions,
  decide,
  dismiss,
  edit,
  rewrite,
  send,
  setAction,
  setOpen
} from './store'

export const SOURCE_ICON: Record<Evidence['source'], LucideIcon> = {
  mail: Mail,
  teams: MessagesSquare,
  calendar: CalendarDays,
  file: FileText,
  me: PenLine
}

export function EvidenceList({ items }: { items: Evidence[] }): JSX.Element {
  return (
    <ul className="a-evidence s">
      {items.map((e) => {
        const Icon = SOURCE_ICON[e.source]
        return (
          <li key={e.label}>
            <Icon size={14} />
            <span className="f3">{e.label}</span>
            <span className="f2">{e.text}</span>
          </li>
        )
      })}
    </ul>
  )
}

export function Reveal({ open, children }: { open: boolean; children: ReactNode }): JSX.Element {
  const still = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className="a-reveal"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: still ? 0 : 0.22 }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Looked({ items }: { items: Evidence[] }): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="a-looked">
      <button className="lnk s f3 flex" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="cut">看过：{items.map((e) => e.label).join('、')}</span>
        <ChevronDown size={14} className="a-chev" />
      </button>
      <Reveal open={open}>
        <EvidenceList items={items} />
      </Reveal>
    </div>
  )
}

const LATIN = /^[a-z]/i
/** 西文名字和前面的汉字之间空一格，中文名字不空 */
const spaced = (name: string): string => (LATIN.test(name) ? ` ${name}` : name)

const Acts = ({ children }: { children: ReactNode }): JSX.Element => (
  <div className="flex a-acts">{children}</div>
)

function Head({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }): JSX.Element {
  return (
    <h3 className="a-title">
      <Icon size={16} />
      <span>{children}</span>
    </h3>
  )
}

function Later({ id }: { id: string }): JSX.Element {
  return (
    <button className="btn quiet" title="S" onClick={() => aside(id)}>
      放一边
    </button>
  )
}

function Reply({ task, p, live }: { task: Task; p: ReplyProduct; live: boolean }): JSX.Element {
  const text = p.drafts[p.version]
  return (
    <>
      <Head icon={SOURCE_ICON[p.via]}>
        {p.nudge ? '催' : '回'}
        {spaced(p.to)} · {p.subject}
      </Head>
      <p className="s f3">
        {p.nudge ? '' : LATIN.test(p.short) ? `${p.short} 问：` : `${p.short}问：`}
        {p.asked}
      </p>
      {live ? (
        <textarea
          data-draft
          className="a-draft"
          aria-label={`给 ${p.to} 的正文，可以直接改`}
          title="点进去直接改，⌘Enter 发送"
          data-busy={p.rewriting}
          value={text}
          rows={1}
          onChange={(e) => edit(task.id, e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter' && e.metaKey) {
              e.preventDefault()
              send(task.id)
            } else if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
      ) : (
        <p className="a-sent">{text}</p>
      )}
      <Looked items={task.evidence} />
      {live && (
        <Acts>
          <button
            className="btn pri"
            title="Enter"
            disabled={p.rewriting || !text.trim()}
            onClick={() => send(task.id)}
          >
            发送
          </button>
          <button className="btn quiet" onClick={() => rewrite(task.id)}>
            {p.rewriting ? '在改' : '换个说法'}
          </button>
          <Later id={task.id} />
        </Acts>
      )}
    </>
  )
}

function Prep({ task, p, live }: { task: Task; p: PrepProduct; live: boolean }): JSX.Element {
  const open = p.open ?? false
  return (
    <>
      <Head icon={FileText}>{p.title}</Head>
      <ul className="a-points">
        {p.points.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      <p className="a-q">
        <span className="f3">要定的事</span>
        {p.questions.map((x) => (
          <span key={x}>{x}</span>
        ))}
      </p>
      <Reveal open={open}>
        <div className="a-full">
          {p.full.map((sec) => (
            <section key={sec.heading}>
              <h4>{sec.heading}</h4>
              {sec.lines.map((x) => (
                <p key={x}>{x}</p>
              ))}
            </section>
          ))}
        </div>
      </Reveal>
      <Looked items={task.evidence} />
      <Acts>
        {(!open || !live) && (
          <button
            className={live ? 'btn pri' : 'btn'}
            title={live ? 'Enter' : undefined}
            onClick={() => setOpen(task.id, !open)}
          >
            {open ? '收起材料' : '打开材料'}
          </button>
        )}
        {live && (
          <button className={open ? 'btn pri' : 'btn quiet'} onClick={() => acknowledge(task.id)}>
            知道了
          </button>
        )}
        {live && open && (
          <button className="btn quiet" onClick={() => setOpen(task.id, false)}>
            收起材料
          </button>
        )}
      </Acts>
    </>
  )
}

function Decide({ task, p, live }: { task: Task; p: DecideProduct; live: boolean }): JSX.Element {
  return (
    <>
      <Head icon={SOURCE_ICON[task.source]}>{p.title}</Head>
      <div className="a-options">
        {p.options.map((o) => (
          <div key={o.id}>
            <p className="b">
              {o.label}
              {p.chosen === o.id && <Check size={14} />}
              {live && o.lean && <span className="a-lean s f2">{o.lean}</span>}
            </p>
            <p className="s">{o.cost}</p>
            <p className="s f2">{o.reason}</p>
          </div>
        ))}
      </div>
      <Looked items={task.evidence} />
      {live && (
        <Acts>
          {p.options.map((o) => (
            <button
              key={o.id}
              className={o.lean ? 'btn pri' : 'btn'}
              title={o.lean ? 'Enter' : undefined}
              onClick={() => decide(task.id, o.id)}
            >
              选{o.label}
            </button>
          ))}
          <Later id={task.id} />
        </Acts>
      )}
    </>
  )
}

export const Me = (): JSX.Element => <span className="a-me">我</span>

function Actions({ task, p, live }: { task: Task; p: ActionsProduct; live: boolean }): JSX.Element {
  const picked = p.items.filter((i) => i.on).length
  return (
    <>
      <Head icon={CalendarDays}>{p.title}</Head>
      <ul className="a-todos">
        {p.items.map((item, i) => (
          <li key={item.text}>
            <button
              className="ck"
              role="checkbox"
              aria-checked={item.on}
              aria-label={item.text}
              disabled={!live}
              onClick={() => setAction(task.id, i, { on: !item.on })}
            >
              <Check size={12} strokeWidth={3} />
            </button>
            <span className={item.on ? 'grow' : 'grow done'}>{item.text}</span>
            <button
              className="a-owner s f2"
              title="换人做"
              aria-label={`${item.text}，${item.owner === 'me' ? '我' : 'Jarvis'}做，按下换人`}
              disabled={!live}
              onClick={() =>
                setAction(task.id, i, { owner: item.owner === 'me' ? 'jarvis' : 'me' })
              }
            >
              {item.owner === 'me' ? <Me /> : <Bot look={JARVIS.look} size={16} />}
              <span>{item.owner === 'me' ? '我来做' : 'Jarvis'}</span>
              <ArrowLeftRight size={12} />
            </button>
          </li>
        ))}
      </ul>
      <Looked items={task.evidence} />
      {live && (
        <Acts>
          <button
            className="btn pri"
            title="Enter"
            disabled={picked === 0}
            onClick={() => createActions(task.id)}
          >
            {picked === p.items.length ? '全部建好' : `建 ${picked} 条`}
          </button>
          <button className="btn quiet" onClick={() => dismiss(task.id)}>
            不用
          </button>
        </Acts>
      )}
    </>
  )
}

/** 今日页和任务页共用。处理完以后同一张卡变成只读 */
export function ProductCard({ task }: { task: Task }): JSX.Element | null {
  const p = task.product
  const live = task.group === 'need'
  switch (p?.kind) {
    case 'reply':
      return <Reply task={task} p={p} live={live} />
    case 'prep':
      return <Prep task={task} p={p} live={live} />
    case 'decide':
      return <Decide task={task} p={p} live={live} />
    case 'actions':
      return <Actions task={task} p={p} live={live} />
    case 'ask':
      return (
        <>
          <Head icon={SOURCE_ICON[task.source]}>{p.title}</Head>
          <p className="s f2">{p.text}</p>
          {live && (
            <Acts>
              <button className="btn pri" title="Enter" onClick={() => begin(task.id)}>
                开始
              </button>
              <button className="btn quiet" onClick={() => dismiss(task.id)}>
                不用
              </button>
            </Acts>
          )}
        </>
      )
    default:
      return null
  }
}
