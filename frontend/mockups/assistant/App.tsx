import {
  Bell,
  Bot as BotIcon,
  BriefcaseBusiness,
  CalendarDays,
  ListChecks,
  Mail,
  MessagesSquare,
  PanelLeft,
  Search,
  SlidersHorizontal,
  Sun,
  type LucideIcon
} from 'lucide-react'
import { MotionConfig } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
// 带扩展名：macOS 不分大小写，裸写会解析到 agents.ts
import AgentsPage from './Agents.jsx'
import { JARVIS } from './agents'
import { Bot } from './Bot'
import { MattersPage } from './MattersPage'
import { Notices } from './Notices'
import { Settings } from './Settings'
import { Simulator } from './Simulator'
import { agentOf, go, jarvisState, look, set, stopAll, useStore, type Page } from './store'
import { Tasks } from './Tasks'
import { Today } from './Today'

const NOT_IN_DEMO = 'demo 里没有做'

const NAV: { id?: Page; name: string; icon: LucideIcon }[] = [
  { id: 'today', name: '今日', icon: Sun },
  { id: 'tasks', name: '任务', icon: ListChecks },
  { id: 'matters', name: '事项', icon: BriefcaseBusiness },
  { name: '邮件', icon: Mail },
  { name: 'Teams', icon: MessagesSquare },
  { name: '日历', icon: CalendarDays },
  { id: 'agents', name: '智能体', icon: BotIcon }
]
const TITLES: Record<Page, string> = {
  today: '今日',
  tasks: '任务',
  matters: '事项',
  agents: '智能体',
  settings: '设置'
}

function NavButton({ id, name, icon: Icon }: (typeof NAV)[number]): JSX.Element {
  const { page, deck } = useStore()
  const need = id === 'today' ? deck.length : 0
  return (
    <button
      aria-label={need ? `${name}，${need} 件需要你` : name}
      aria-current={id === page ? 'page' : undefined}
      aria-disabled={id ? undefined : true}
      title={id ? name : NOT_IN_DEMO}
      onClick={() => id && go(id)}
    >
      <Icon size={18} strokeWidth={1.75} />
      <span>{name}</span>
      {need > 0 && <span className="num">{need}</span>}
    </button>
  )
}

function NoticeLog(): JSX.Element {
  const { noticeLog } = useStore()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: Event): void => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !box.current?.contains(event.target as Node)
      )
        setOpen(false)
    }
    addEventListener('mousedown', close)
    addEventListener('keydown', close)
    return () => {
      removeEventListener('mousedown', close)
      removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div ref={box} className="a-bell">
      <button
        className="ib"
        aria-label="通知"
        title="通知"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Bell size={16} />
      </button>
      {open && (
        <div className="menu a-log">
          {noticeLog.length === 0 && <p className="a-log-empty f3">还没有新通知</p>}
          {noticeLog.map((n) => (
            <button
              key={n.id}
              onClick={() => {
                setOpen(false)
                look(n.taskId)
              }}
            >
              <Bot look={agentOf(n.agent).look} size={16} />
              <span className="cut">{n.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function App(): JSX.Element {
  const s = useStore()
  const main = useRef<HTMLDivElement>(null)

  useEffect(() => stopAll, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = s.theme
  }, [s.theme])
  useEffect(() => {
    const hash = new URLSearchParams({ page: s.page })
    if (s.page === 'matters') {
      hash.set('at', s.at)
      if (s.layout === 'tabs') hash.set('layout', s.layout)
    }
    if (s.theme === 'dark') hash.set('theme', s.theme)
    history.replaceState(null, '', `#${hash}`)
  }, [s.page, s.at, s.layout, s.theme])
  // 焦点留在导航按钮上的话，回车会再点一次导航，而不是卡片的主按钮
  useEffect(() => main.current?.focus({ preventScroll: true }), [s.page])

  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}>
      <div className="desk">
        <div className="win nolist a-win">
          <header className="top">
            <div className="tl">
              <div className="lights" aria-hidden>
                <i style={{ background: '#ff5f57' }} />
                <i style={{ background: '#febc2e' }} />
                <i style={{ background: '#28c840' }} />
              </div>
              {/* 事项页的名字在列表列的表头 */}
              {s.page === 'matters' ? (
                <button
                  className="ib"
                  aria-label={s.listOpen ? '收起列表' : '展开列表'}
                  title={`${s.listOpen ? '收起列表' : '展开列表'}  [`}
                  aria-expanded={s.listOpen}
                  onClick={() => set({ listOpen: !s.listOpen })}
                >
                  <PanelLeft size={16} />
                </button>
              ) : (
                <span className="where">{TITLES[s.page]}</span>
              )}
            </div>
            <div className="grow" />
            <div className="flex a-tools">
              <button className="ib" aria-label="搜索" aria-disabled title={NOT_IN_DEMO}>
                <Search size={16} />
              </button>
              <NoticeLog />
              <button
                className="a-ask s"
                onClick={() => {
                  go('tasks')
                  setTimeout(() => document.getElementById('new-task')?.focus(), 60)
                }}
              >
                <Bot
                  look={JARVIS.look}
                  state={jarvisState(s)}
                  size={16}
                  live={s.page !== 'today' && s.runs.length > 0}
                />
                问 Jarvis
              </button>
            </div>
          </header>
          <div className="body">
            <nav className="rail" aria-label="主导航">
              {NAV.map((item) => (
                <NavButton key={item.name} {...item} />
              ))}
              <div className="push" />
              <NavButton id="settings" name="设置" icon={SlidersHorizontal} />
            </nav>
            <div className="canvas" ref={main} tabIndex={-1}>
              {s.page === 'today' && <Today />}
              {s.page === 'tasks' && <Tasks />}
              {s.page === 'matters' && <MattersPage />}
              {s.page === 'agents' && <AgentsPage />}
              {s.page === 'settings' && <Settings />}
            </div>
          </div>
          <Notices />
        </div>
      </div>
      <Simulator />
    </MotionConfig>
  )
}
