// morph：步骤图标变形。空心圆 → 转动的环 → 勾，最后一步停在「等我」的圆点。
// 减少动效：直接切换，环不转，用「第 n / 3 步」写明进度。

import { useEffect, useState } from 'react'

import { cn } from '@shared/lib/cn'

import { useLabMotion, useLabSequence } from '../../../lab'
import { StepIcon, type StepIconState } from '../../../parts/StepIcon'

const STEPS = ['汇总相关邮件', '读 Notion 上的方案', '写议程和待决问题']

/** 每一拍三步的状态 */
const BEATS: StepIconState[][] = [
  ['todo', 'todo', 'todo'],
  ['running', 'todo', 'todo'],
  ['done', 'running', 'todo'],
  ['done', 'done', 'running'],
  ['done', 'done', 'waiting']
]

export function MorphDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const [beat, setBeat] = useState(0)

  useEffect(() => {
    seq.run(async ({ wait }) => {
      setBeat(0)
      for (let i = 1; i < BEATS.length; i++) {
        await wait(i === 1 ? 400 : 1300)
        setBeat(i)
      }
    })
  }, [playKey, seq])

  const states = BEATS[beat]!
  const current = states.findIndex((s) => s === 'running' || s === 'waiting')

  return (
    <div className="flex w-full max-w-[260px] flex-col gap-1">
      {STEPS.map((title, i) => (
        <div key={title} className="flex h-7 items-center gap-2.5 px-1">
          <StepIcon state={states[i]!} />
          <span
            className={cn(
              'truncate text-meta',
              states[i] === 'todo'
                ? 'text-ink-fg-3'
                : states[i] === 'done'
                  ? 'text-ink-fg-2'
                  : 'text-ink-fg'
            )}
          >
            {title}
          </span>
          {m.reduced && i === current ? (
            <span className="ml-auto shrink-0 text-micro tabular-nums text-ink-fg-2">
              第 {current + 1} / {STEPS.length} 步
            </span>
          ) : null}
        </div>
      ))}
    </div>
  )
}
