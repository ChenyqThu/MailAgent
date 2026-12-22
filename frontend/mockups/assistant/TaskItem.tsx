import { Check } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type JSX, type MouseEvent, type ReactNode } from 'react'
import { Bot } from './Bot'
import { EvidenceList, Me, ProductCard, Reveal } from './Card'
import type { Task } from './data'
import { INBOX } from './matterData'
import { complete, giveAll, reopen, snooze, takeBack, toggle } from './matterStore'
import { focusAfter, useMoveUi } from './MoveUi'
import { agentOf, openTask, stepText, useStore } from './store'
import { sourceName, StepRow, Waiting } from './Tasks'

/** 进出列表时收起和展开高度，下面的行跟着走 */
export function Fold({ children, x = 0 }: { children: ReactNode; x?: number }): JSX.Element {
  const still = useReducedMotion()
  return (
    <motion.div
      className="m-fold"
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0, x: still ? 0 : x }}
      transition={{ duration: still ? 0 : 0.26, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  )
}

/** 键盘和悬停按钮走同一套动作 */
export function runKey(
  task: Task,
  key: string,
  row: Element,
  ui: ReturnType<typeof useMoveUi>
): boolean {
  const next = focusAfter([task.id])
  if (key === 'm') ui.pick([task.id], row, next)
  else if (task.group === 'done') return false
  else if (key === 'e') {
    complete([task.id])
    next()
  } else if (key === 's' && task.group !== 'later') {
    snooze([task.id])
    next()
  } else if (key === 'h') {
    if (task.owner === 'me') giveAll([task.id])
    else takeBack(task.id)
  } else return false
  return true
}

function Acts({ task }: { task: Task }): JSX.Element {
  const ui = useMoveUi()
  const mine = task.owner === 'me'
  return (
    <span className="m-acts">
      {task.group !== 'done' && (
        <button title="H" onClick={() => (mine ? giveAll([task.id]) : takeBack(task.id))}>
          {mine ? '交给 Jarvis' : '我来做'}
        </button>
      )}
      {/* 卡片里已经有「放一边」 */}
      {task.group !== 'done' && task.group !== 'later' && task.group !== 'need' && (
        <button title="S" onClick={() => snooze([task.id])}>
          稍后
        </button>
      )}
      <button
        title="M"
        aria-haspopup="dialog"
        onClick={(e) => ui.pick([task.id], e.currentTarget, focusAfter([task.id]))}
      >
        {task.matter === INBOX ? '归到事项' : '移到'}
      </button>
    </span>
  )
}

function Body({ task, now }: { task: Task; now: number }): JSX.Element {
  const steps = task.steps.length > 0 && (task.group === 'doing' || !task.product)
  return (
    <div className="m-body">
      {task.product && (
        <div className="a-card" data-kind={task.product.kind}>
          <ProductCard task={task} />
        </div>
      )}
      <Waiting task={task} />
      {steps && (
        <ul className="a-steps s">
          {task.steps.map((s) => (
            <StepRow key={s.id} step={s} now={now} />
          ))}
        </ul>
      )}
      {!task.product && task.group !== 'doing' && task.evidence.length > 0 && (
        <EvidenceList items={task.evidence} />
      )}
      {!task.product && task.group !== 'doing' && (
        <p className="m-from xs f3">
          <span className="cut">{task.from}</span>
          <button className="lnk" onClick={() => openTask(task.id)}>
            在任务页打开
          </button>
        </p>
      )}
    </div>
  )
}

export function TaskItem({
  task,
  now,
  open,
  dim,
  picking
}: {
  task: Task
  now: number
  open: boolean
  /** 整理提议指着的几件 */
  dim?: boolean
  picking?: { on: boolean; picked: string[]; pick: (id: string, range: boolean) => void }
}): JSX.Element {
  const ui = useMoveUi()
  const { reveal } = useStore()
  const still = useReducedMotion()
  const [ticked, setTicked] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const done = task.group === 'done'
  const mine = task.owner === 'me'
  const chosen = picking?.picked.includes(task.id) ?? false
  const who = mine ? '你来做' : `${agentOf(task.owner).name} 在跟`

  useEffect(() => {
    if (reveal?.id !== task.id) return
    row.current?.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' })
    row.current?.querySelector<HTMLElement>('[data-item]')?.focus({ preventScroll: true })
    // 只在点了链接的那一次滚过去
  }, [reveal])

  const tick = (): void => {
    if (done) return reopen(task.id)
    if (ticked) return
    setTicked(true)
    // 先让勾落下，再收起这一行
    setTimeout(() => complete([task.id]), still ? 0 : 420)
  }
  const press = (e: MouseEvent): void => {
    if (picking && (picking.on || e.metaKey || e.ctrlKey || e.shiftKey))
      picking.pick(task.id, e.shiftKey)
    else toggle(task, !open)
  }

  return (
    <div
      ref={row}
      className="m-item"
      data-open={open}
      data-group={task.group}
      data-chosen={chosen}
      data-hint={dim}
      data-moving={ui.dragging.includes(task.id)}
    >
      <div
        className="m-head"
        onPointerDown={(e) => {
          if ((e.target as Element).closest('.m-acts, .m-ring, .ck')) return
          const ids = chosen && picking ? picking.picked : [task.id]
          ui.hold(e, ids, task.title, focusAfter(ids))
        }}
      >
        {picking?.on ? (
          <button
            className="ck"
            role="checkbox"
            aria-checked={chosen}
            aria-label={`选中：${task.title}`}
            onClick={(e) => picking.pick(task.id, e.shiftKey)}
          >
            <Check size={12} strokeWidth={3} />
          </button>
        ) : (
          <button
            className="m-ring"
            data-on={done || ticked}
            aria-label={`${done ? '重新打开' : '做完'}：${task.title}`}
            title={done ? '重新打开' : '做完'}
            onClick={tick}
          >
            <Check size={11} strokeWidth={3.5} />
          </button>
        )}
        <button className="m-main" data-item={task.id} aria-expanded={open} onClick={press}>
          <span className={done || ticked ? 'cut m-title f3' : 'cut m-title'}>{task.title}</span>
          <span className="cut xs f3">
            {sourceName(task.source)}
            {task.group !== 'doing' ? (
              <>
                {' · '}
                <span className={task.group === 'need' ? 'acc' : undefined}>{task.now}</span>
              </>
            ) : (
              // 展开以后下面就是步骤，不重复
              !open && ` · ${stepText(task, now)}`
            )}
          </span>
        </button>
        {!picking?.on && <Acts task={task} />}
        <span className="xs f3 m-time">{task.time}</span>
        <span className="m-who" title={who} role="img" aria-label={who}>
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
        </span>
      </div>
      <Reveal open={open && !picking?.on}>
        <Body task={task} now={now} />
      </Reveal>
    </div>
  )
}
