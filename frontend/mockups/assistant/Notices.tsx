import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState, type JSX, type Ref } from 'react'
import { Bot } from './Bot'
import {
  agentOf,
  closeNotice,
  look,
  openTask,
  primary,
  undo,
  undoTask,
  useNow,
  useStore,
  type Notice
} from './store'

const STAY_MS = 6000

function Banner({
  notice,
  live,
  ref
}: {
  notice: Notice
  live: boolean
  ref?: Ref<HTMLDivElement>
}): JSX.Element {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held) return
    const timer = setTimeout(() => closeNotice(notice.id), STAY_MS)
    return () => clearTimeout(timer)
  }, [held, notice.id])
  const { taskId } = notice
  return (
    <motion.div
      ref={ref}
      layout="position"
      className="a-notice"
      role="status"
      initial={{ opacity: 0, x: 48 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 48, transition: { duration: 0.2 } }}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <Bot
        look={agentOf(notice.agent).look}
        state={notice.action === 'undo' ? 'done' : 'waiting'}
        size={32}
        live={live}
      />
      <div className="grow">
        <p className="s b cut">{notice.title}</p>
        <p className="s f2 a-two">{notice.body}</p>
        <div className="flex a-notice-acts">
          {notice.action === 'primary' ? (
            <button
              className="btn sm"
              onClick={() => {
                if (notice.label === '打开材料') look(taskId)
                primary(taskId)
                closeNotice(notice.id)
              }}
            >
              {notice.label}
            </button>
          ) : (
            <button
              className="btn sm"
              onClick={() => {
                undoTask(taskId)
                closeNotice(notice.id)
              }}
            >
              撤回
            </button>
          )}
          <button
            className="btn sm quiet"
            onClick={() => {
              closeNotice(notice.id)
              if (notice.action === 'undo') openTask(taskId)
              else look(taskId)
            }}
          >
            看看
          </button>
        </div>
      </div>
    </motion.div>
  )
}

export function Notices(): JSX.Element {
  const { notices } = useStore()
  return (
    <div className="a-notices">
      <AnimatePresence mode="popLayout">
        {notices.map((n, i) => (
          <Banner key={n.id} notice={n} live={i === 0} />
        ))}
      </AnimatePresence>
    </div>
  )
}

/** 「已发给 Grace，10 秒内可撤回」。只显示最近一件，撤回或到时后露出前一件 */
export function UndoLines(): JSX.Element {
  const { undos } = useStore()
  const now = useNow(250)
  return (
    <div className="a-undos">
      <AnimatePresence initial={false} mode="popLayout">
        {undos.slice(0, 1).map((u) => (
          <motion.div
            key={u.id}
            className="a-undo s"
            role="status"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
          >
            <span className="f2 cut">
              {u.text}，{Math.max(1, Math.round((u.until - now) / 1000))} 秒内可
              {u.verb ?? '撤回'}
            </span>
            <button className="lnk b" title="Z" onClick={() => undo(u.id)}>
              {u.verb ?? '撤回'}
            </button>
            {undos.length > 1 && <span className="f3">前面还有 {undos.length - 1} 件</span>}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
