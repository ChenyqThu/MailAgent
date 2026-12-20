// shimmer：当前步骤的流光，用产品共享的 ShimmerText（字形高光：一道高光扫过文字笔画，transform 驱动）。
// 一周 = shimmer.period 按慢放换算后交给 periodMs，改滑杆、切慢放都即时生效。
// 同一时刻全页最多一处流光：这里只给「当前步骤」那一行。
// 减少动效：文字静态加粗，环静止，并写明「第 2 / 5 步」。

import { StepIcon } from '@shared/agent-activity'
import { ShimmerText } from '@shared/components/ShimmerText'
import { cn } from '@shared/lib/cn'

import { RUN_REVIEW_PREP } from '../../../fixtures'
import { useLabMotion } from '../../../lab'

const STEPS = RUN_REVIEW_PREP.steps.slice(0, 3)

export function ShimmerDemo(): React.JSX.Element {
  const m = useLabMotion()
  return (
    <div className="flex w-full max-w-[300px] flex-col gap-1">
      {STEPS.map((s, i) => {
        const current = i === 1
        return (
          <div key={s.id} className="flex h-7 items-center gap-2.5 px-1">
            <StepIcon state={i === 0 ? 'done' : current ? 'running' : 'todo'} />
            <span
              className={cn(
                'truncate text-meta',
                current
                  ? m.reduced
                    ? 'font-semibold text-ink-fg'
                    : 'font-medium'
                  : i === 0
                    ? 'text-ink-fg-2'
                    : 'text-ink-fg-3'
              )}
            >
              {current && !m.reduced ? (
                <ShimmerText text={s.work} periodMs={m.ms(m.tokens.shimmer.period)} />
              ) : current ? (
                s.work
              ) : (
                s.title
              )}
            </span>
            {current && m.reduced ? (
              <span className="ml-auto shrink-0 text-micro tabular-nums text-ink-fg-2">
                第 2 / {RUN_REVIEW_PREP.steps.length} 步
              </span>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
