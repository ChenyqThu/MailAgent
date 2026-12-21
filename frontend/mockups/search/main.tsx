// 搜索 UI 原型。方案见 docs/plans/search-optimization/plan.md。
// 起法：.claude/launch.json 的 `search-mockup`（端口 5203）。底部深色条是原型切换器，不属于产品。
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BarChart3,
  Briefcase,
  CalendarDays,
  Inbox,
  MessageSquare,
  Search,
  Settings,
  Sun,
  Users
} from 'lucide-react'
import '../../src/electron/renderer/index.css'
import './mockup.css'
import { MAILS } from './fixtures'
import { fullDay } from './model'
import { SearchSurface } from './SearchSurface'

const SCENES: Array<[string, string]> = [
  ['刚打开', ''],
  ['搜内容', '报价'],
  ['搜人', '林越'],
  ['带时间', '报价 9月'],
  ['提问', '上周谁提到了价格调整'],
  ['AI 回答', '上周谁提到了价格调整'],
  ['命令', '/']
]
const RAIL = [Inbox, Briefcase, Sun, CalendarDays, MessageSquare, Users, BarChart3]
const params = new URLSearchParams(location.search)
const light0 = params.get('t') === 'light'
const theme = (light: boolean): void => {
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  document.documentElement.classList.toggle('dark', !light)
}
theme(light0)

function App(): React.ReactElement {
  const [scene, setScene] = useState(Number(params.get('s') ?? 1))
  const [light, setLight] = useState(light0)
  const [open, setOpen] = useState<'open' | 'closing' | null>('open')
  const [tab, setTab] = useState(params.has('tab'))
  const [toast, setToast] = useState('')
  const [compact, setCompact] = useState(false)
  const main = useRef<HTMLDivElement>(null)
  useEffect(() => theme(light), [light])
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setCompact(e!.contentRect.width < 900))
    ro.observe(main.current!)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        setOpen((o) => (o === 'open' ? 'closing' : 'open'))
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const done = (s: string): void => {
    setToast(s)
    window.setTimeout(() => setToast(''), 1600)
  }
  const surface = (container: 'panel' | 'tab'): React.ReactElement => (
    <SearchSurface
      key={`${container}-${scene}`}
      seed={SCENES[scene]![1]}
      seedAi={scene === 5}
      compact={compact}
      onOpen={done}
      onClose={() => setOpen('closing')}
      onPin={
        container === 'panel'
          ? () => {
              setTab(true)
              setOpen(null)
            }
          : undefined
      }
    />
  )
  return (
    <div
      ref={main}
      className="relative flex h-screen flex-col overflow-hidden bg-ink-0 text-ink-fg"
    >
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-ink-border-soft bg-ink-1 pl-20 pr-3 text-meta">
        <button
          type="button"
          onClick={() => setTab(false)}
          className={`h-7 rounded-md px-3 ${tab ? 'text-ink-fg-2' : 'bg-ink-fg/[0.08] text-ink-fg'}`}
        >
          收件箱
        </button>
        {tab && (
          <span className="flex h-7 items-center rounded-md bg-ink-fg/[0.08] px-3 text-ink-fg">
            搜索：{SCENES[scene]![1] || '新标签页'}
          </span>
        )}
        <button
          type="button"
          aria-label="搜索"
          onClick={() => setOpen('open')}
          className="ml-auto flex h-7 items-center gap-2 rounded-md px-2 text-ink-fg-2 hover:bg-ink-fg/[0.08]"
        >
          <Search size={14} />
          ⌘K
        </button>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav
          className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-ink-border-soft bg-ink-1 pt-3"
          aria-label="主导航"
        >
          {RAIL.map((I, i) => (
            <span
              key={i}
              className={`grid h-9 w-9 place-items-center rounded-lg ${i === 0 && !tab ? 'bg-ink-fg/[0.1] text-ink-fg' : 'text-ink-fg-2'}`}
            >
              <I size={18} strokeWidth={1.7} />
            </span>
          ))}
          <span className="mb-4 mt-auto text-ink-fg-2">
            <Settings size={18} strokeWidth={1.7} />
          </span>
        </nav>
        {tab ? (
          <main className="min-w-0 flex-1 [--sx-bg:rgb(var(--ink-0))]">{surface('tab')}</main>
        ) : (
          <>
            <div className="w-[340px] shrink-0 overflow-hidden border-r border-ink-border-soft">
              {MAILS.slice(0, 14).map((m, i) => (
                <div
                  key={m.id}
                  className={`border-b border-ink-border-soft px-4 py-2.5 ${i === 1 ? 'bg-ink-fg/[0.06]' : ''}`}
                >
                  <div className="flex justify-between text-meta text-ink-fg-2">
                    <span>{m.sender}</span>
                    <span>{fullDay(m.date)}</span>
                  </div>
                  <div className="truncate text-body">{m.subject}</div>
                </div>
              ))}
            </div>
            <main className="min-w-0 flex-1 px-10 py-8">
              <h1 className="text-subj font-semibold">{MAILS[1]!.subject}</h1>
              <p className="mt-4 max-w-[60ch] text-body leading-6 text-ink-fg-1">
                {MAILS[1]!.body}
              </p>
            </main>
          </>
        )}
      </div>
      {open && !tab && (
        <>
          <div
            className="sx-veil"
            data-closing={open === 'closing'}
            onClick={() => setOpen('closing')}
          />
          <section
            role="dialog"
            aria-modal
            aria-label="搜索"
            data-closing={open === 'closing'}
            onAnimationEnd={(e) => {
              if (open === 'closing' && e.target === e.currentTarget) setOpen(null)
            }}
            className="sx-panel [--sx-bg:rgb(var(--ink-1))]"
            style={light ? ({ '--sx-bg': 'rgb(var(--ink-3))' } as React.CSSProperties) : undefined}
          >
            {surface('panel')}
          </section>
        </>
      )}
      {toast && (
        <div
          role="status"
          className="absolute right-4 top-14 z-[60] rounded-[var(--r-ctl)] border border-ink-border bg-ink-3 px-3 py-2 text-aux"
        >
          {toast}
        </div>
      )}
      <div className="mk-bar">
        {SCENES.map(([n], i) => (
          <button
            key={n}
            type="button"
            data-on={scene === i}
            onClick={() => {
              setScene(i)
              if (!tab) setOpen('open')
            }}
          >
            {n}
          </button>
        ))}
        <button
          type="button"
          data-on={tab}
          onClick={() => {
            setTab(!tab)
            setOpen('open')
          }}
        >
          标签页
        </button>
        <button type="button" onClick={() => setLight(!light)}>
          {light ? '深色' : '浅色'}
        </button>
      </div>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
