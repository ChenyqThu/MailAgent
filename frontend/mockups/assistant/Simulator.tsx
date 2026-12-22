import type { JSX } from 'react'
import { LEVELS, SIMS, type SimKey } from './data'
import { reset, setLevel, setTheme, simulate, useStore } from './store'

const EVENTS: [SimKey, string][] = [
  ['mail', '客户来信'],
  ['teams', 'Teams 有人 @我'],
  ['meeting', '会议还有 30 分钟'],
  ['after', '会议刚结束'],
  ['nudge', '对方 3 天没回']
]

export function Simulator(): JSX.Element {
  const { level, theme, runs } = useStore()
  return (
    // 按这里不该把焦点从正在改的卡片上抢走
    <footer className="strip a-sim xs" aria-label="模拟" onMouseDown={(e) => e.preventDefault()}>
      <span className="b">模拟</span>
      {EVENTS.map(([key, name]) => (
        <button
          key={key}
          className="a-sim-btn"
          disabled={runs.includes(SIMS[key].taskId)}
          onClick={() => simulate(key)}
        >
          {name}
        </button>
      ))}
      <span className="grow" />
      <span className="flex">
        放手程度
        <span className="seg" role="group" aria-label="模拟：放手程度">
          {LEVELS.map((l) => (
            <button key={l.id} aria-pressed={level === l.id} onClick={() => setLevel(l.id)}>
              {l.name}
            </button>
          ))}
        </span>
      </span>
      <span className="seg" role="group" aria-label="主题">
        <button aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>
          浅色
        </button>
        <button aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
          深色
        </button>
      </span>
      <button className="a-sim-btn" onClick={reset}>
        重置
      </button>
    </footer>
  )
}
