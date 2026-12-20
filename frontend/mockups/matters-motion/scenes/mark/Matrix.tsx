// 状态矩阵：八种状态 × 四个尺寸，每行带默认配套文案。
// 同一时刻只让一行在循环：点哪一行，那一行的标记动起来，其余停在静帧。

import { AssistantMark, type AssistantMarkSize, type AssistantState } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { ASSISTANT_STATES, ASSISTANT_STATE_NAME, assistantLabel } from '../../parts/AssistantMark'
import { useLoopOwner } from './shared'

const SIZES: readonly AssistantMarkSize[] = [16, 22, 32, 48]

/** 每个状态一句「什么时候出现」 */
const WHEN: Record<AssistantState, string> = {
  resting: '没有运行，没有待决',
  checking: '简报、查看、分诊在跑',
  running: '有步骤在跑',
  drafting: '在生成草稿或总结',
  waiting: '有未答的决策卡',
  done: '刚完成一个任务',
  stuck: '步骤超时没有进展',
  error: '运行失败'
}

const LOOP_NOTE: Partial<Record<AssistantState, string>> = {
  resting: '眨眼',
  checking: '呼吸',
  running: '转动',
  drafting: '摆动'
}

export function Matrix({
  playRow,
  onPlayRow
}: {
  playRow: AssistantState
  onPlayRow(s: AssistantState): void
}): React.JSX.Element {
  const { owner, setOwner } = useLoopOwner()
  return (
    <div className="mk-panel overflow-hidden rounded-[var(--r-card)] border border-ink-border/50">
      <div
        className="grid items-end gap-x-1 border-b border-ink-border/40 px-3 py-1.5 text-micro text-ink-fg-3"
        style={{ gridTemplateColumns: '118px repeat(4, 72px) 1fr' }}
      >
        <span>状态</span>
        {SIZES.map((s) => (
          <span key={s} className="text-center tabular-nums">
            {s} px
          </span>
        ))}
        <span className="pl-3">配套文案（22 px）</span>
      </div>
      <ul>
        {ASSISTANT_STATES.map((s) => {
          const playing = owner === 'matrix' && playRow === s
          return (
            <li key={s}>
              <button
                type="button"
                data-matrix-row={s}
                aria-pressed={playing}
                onClick={() => {
                  setOwner('matrix')
                  onPlayRow(s)
                }}
                className={cn(
                  'mk-row-hit grid w-full items-center gap-x-1 px-3 py-1.5 text-left',
                  playing && 'bg-ink-2/60'
                )}
                style={{ gridTemplateColumns: '118px repeat(4, 72px) 1fr' }}
              >
                <span className="min-w-0">
                  <span className="block text-meta font-medium text-ink-fg">
                    {ASSISTANT_STATE_NAME[s]}
                  </span>
                  <span className="block truncate text-micro text-ink-fg-3">
                    {playing && LOOP_NOTE[s] ? `${LOOP_NOTE[s]}中` : WHEN[s]}
                  </span>
                </span>
                {SIZES.map((size) => (
                  <span key={size} className="grid h-[64px] place-items-center">
                    <AssistantMark
                      state={s}
                      size={size}
                      count={s === 'waiting' ? 2 : undefined}
                      still={!playing}
                    />
                  </span>
                ))}
                <span className="flex h-[64px] items-center gap-2 pl-3">
                  <AssistantMark
                    state={s}
                    size={22}
                    label={assistantLabel(s, {
                      count: s === 'waiting' ? 2 : undefined,
                      detail: s === 'done' ? '3 份产出' : s === 'running' ? '正在读相关邮件' : undefined
                    })}
                    count={s === 'waiting' ? 2 : undefined}
                    still={!playing}
                  />
                  {s === 'resting' ? (
                    <span className="text-micro text-ink-fg-3">无配套文案</span>
                  ) : null}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
