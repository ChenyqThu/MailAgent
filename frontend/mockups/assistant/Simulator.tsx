import type { JSX } from 'react'
import { LEVELS, SIMS, type SimKey } from './data'
import { INBOX } from './matterData'
import { addTraining, clearInbox, trainingLeft } from './matterStore'
import { reset, set, setLevel, setTheme, simulate, useStore, type Layout } from './store'

const EVENTS: [SimKey, string][] = [
  ['mail', '客户来信'],
  ['teams', 'Teams 有人 @我'],
  ['meeting', '会议还有 30 分钟'],
  ['after', '会议刚结束'],
  ['nudge', '对方 3 天没回']
]

export function Simulator(): JSX.Element {
  const { level, theme, runs, page, layout, tasks } = useStore()
  const matters = page === 'matters'
  const layouts: [Layout, string, string][] = [
    ['split', '方案一', '任务在左，对话在右'],
    ['tabs', '方案二', '任务、对话、资料三个标签']
  ]
  return (
    // 按这里不该把焦点从正在改的卡片上抢走
    <footer className="strip a-sim xs" aria-label="模拟" onMouseDown={(e) => e.preventDefault()}>
      <span className="b">模拟</span>
      {matters && (
        <>
          <button
            className="a-sim-btn"
            disabled={runs.includes(SIMS.single.taskId)}
            onClick={() => simulate('single')}
          >
            来一封单件邮件
          </button>
          <button className="a-sim-btn" disabled={!trainingLeft(tasks)} onClick={addTraining}>
            同主题的第三件任务
          </button>
          <button
            className="a-sim-btn"
            disabled={runs.includes(SIMS.known.taskId)}
            onClick={() => simulate('known')}
          >
            已有事项来新消息
          </button>
          <button
            className="a-sim-btn"
            disabled={!tasks.some((t) => t.matter === INBOX)}
            onClick={clearInbox}
          >
            清空收集箱
          </button>
        </>
      )}
      {(matters ? [] : EVENTS).map(([key, name]) => (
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
      {matters && (
        <span className="flex m-sim-layout">
          <span className="m-sim-label">事项布局</span>
          <span className="seg" role="group" aria-label="事项布局">
            {layouts.map(([id, name, tip]) => (
              <button
                key={id}
                title={tip}
                aria-pressed={layout === id}
                onClick={() => set({ layout: id })}
              >
                {name}
              </button>
            ))}
          </span>
        </span>
      )}
      <span className="flex">
        <span className={matters ? 'm-sim-label' : undefined}>放手程度</span>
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
