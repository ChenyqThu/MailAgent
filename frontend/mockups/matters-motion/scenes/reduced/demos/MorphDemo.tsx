// 第 3 行：图标变形。真实的 StepIcon，三行步骤各自从不同的状态开始，每按一次往下一个状态走：
// 未开始 → 进行中 → 完成 → 等我 → 已停止 → 回到未开始。
// 正常：圆变环、环变勾、环收成点，220 ms（morph 令牌）。减少动效：直接切换。

import { useState } from 'react'

import { StepIcon, type StepIconState } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { type Bus, useBusEffect } from '../bus'

const CYCLE: readonly StepIconState[] = ['todo', 'running', 'done', 'waiting', 'stopped']

const STATE_NAME: Record<StepIconState, string> = {
  todo: '未开始',
  running: '进行中',
  stuck: '卡住',
  done: '完成',
  waiting: '等我',
  stopped: '已停止',
  failed: '失败'
}

const STEPS = [
  { title: '汇总相关邮件', offset: 0 },
  { title: '读 Notion 上的方案', offset: 1 },
  { title: '查 KOS 里的历史决策', offset: 2 }
] as const

export function MorphDemo({ bus }: { bus: Bus }): React.JSX.Element {
  const [tick, setTick] = useState(0)
  useBusEffect(bus, () => setTick((t) => t + 1))
  return (
    <ul className="space-y-2.5" data-morph-demo="">
      {STEPS.map((s) => {
        const state = CYCLE[(tick + s.offset) % CYCLE.length]!
        return (
          <li key={s.title} className="flex items-center gap-3" data-morph-row="" data-state={state}>
            <StepIcon state={state} className="h-7 w-7" />
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-meta',
                state === 'todo' ? 'text-ink-fg-3' : 'text-ink-fg'
              )}
            >
              {s.title}
            </span>
            <span className="shrink-0 text-micro tabular-nums text-ink-fg-3">
              {STATE_NAME[state]}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
