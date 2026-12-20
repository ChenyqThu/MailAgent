// 第 6 行：标记的呼吸、眨眼、转动。八个真实的助手标记，一个是「当前」的：
// 正常：当前这一个在循环（查看中呼吸、执行中环转动、休息时偶尔眨眼……），其余静帧，保证同一时刻只有一处在动。
// 减少动效：全部静止，八种状态靠形状和文案区分：环、弧、笔、圆点、勾、虚线环、警示三角。
// 触发就是「换下一个状态」。

import { useState } from 'react'

import { AssistantMark, type AssistantState } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../../lab'

import { ASSISTANT_STATES, ASSISTANT_STATE_NAME } from '../../../parts/AssistantMark'
import { type Bus, useBusEffect } from '../bus'

/** 每种状态的一句话：它在动效下做什么、靠什么区分 */
const NOTE: Record<AssistantState, string> = {
  resting: '静止，偶尔眨眼',
  checking: '缓慢呼吸',
  running: '一道环绕标记转动',
  drafting: '书写式的小幅摆动',
  waiting: '强调色圆点弹一次',
  done: '勾描出来一次',
  stuck: '环停转，变虚线',
  error: '静止，警示色'
}

/** 减少动效时：同一个状态改靠什么区分 */
const REDUCED_NOTE: Record<AssistantState, string> = {
  resting: '静止，不眨眼，没有角标',
  checking: '静止，不呼吸；细环',
  running: '静止，不转；粗弧',
  drafting: '静止，不摆动；笔',
  waiting: '圆点直接出现，不弹',
  done: '勾直接出现，不描',
  stuck: '虚线环',
  error: '警示三角，失败色'
}

export function MarkDemo({ bus }: { bus: Bus }): React.JSX.Element {
  // 从「查看中」开始：第一眼就能看到呼吸
  const [cur, setCur] = useState(1)
  useBusEffect(bus, () => setCur((c) => (c + 1) % ASSISTANT_STATES.length))
  const current = ASSISTANT_STATES[cur]!
  const { reduced } = useLabMotion()
  return (
    <div data-mark-demo="" data-current={current}>
      <ul className="grid grid-cols-4 gap-x-1 gap-y-2.5">
        {ASSISTANT_STATES.map((s) => {
          const on = s === current
          return (
            <li
              key={s}
              data-mark-cell={s}
              data-on={on ? 'true' : 'false'}
              className={cn(
                'flex flex-col items-center gap-1.5 rounded-[var(--r-ctl)] px-1 py-2 transition-colors',
                on ? 'bg-ink-fg/[0.06]' : ''
              )}
            >
              <AssistantMark state={s} size={32} count={s === 'waiting' ? 2 : undefined} still={!on} alive={on} />
              <span className={cn('text-micro', on ? 'font-medium text-ink-fg' : 'text-ink-fg-3')}>
                {ASSISTANT_STATE_NAME[s]}
              </span>
            </li>
          )
        })}
      </ul>
      <p className="mt-1.5 border-t border-ink-border/40 pt-1.5 text-micro text-ink-fg-2" data-mark-note="">
        当前 · {ASSISTANT_STATE_NAME[current]}：{(reduced ? REDUCED_NOTE : NOTE)[current]}
      </p>
    </div>
  )
}
