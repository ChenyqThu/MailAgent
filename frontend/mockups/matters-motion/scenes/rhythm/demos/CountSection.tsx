// 第四节：计数跳动。「已处理 3 · 还剩 2」这类计数变化时，数字用 swap 弹簧滚动。
// 变大向上滚，变小向下滚。减少动效时直接换数字。

import { useState } from 'react'

import { useLabMotion, useStageKeydown } from '../../../lab'
import { AssistantMark } from '../../../parts/AssistantMark'
import { CountSwap, ProgressCount } from '../CountSwap'
import { Section, Well } from '../Section'
import { PressButton } from '../ui'

type Step = { kind: 'answer' } | { kind: 'arrive'; n: number }

export function CountSection(): React.JSX.Element {
  const m = useLabMotion()
  const [done, setDone] = useState(3)
  const [remaining, setRemaining] = useState(2)
  const [history, setHistory] = useState<Step[]>([])

  const apply = (s: Step): void => {
    if (s.kind === 'answer') {
      if (remaining <= 0) return
      setDone((d) => d + 1)
      setRemaining((r) => r - 1)
    } else {
      setRemaining((r) => r + s.n)
    }
    setHistory((h) => [...h, s])
  }
  const undo = (): void => {
    const s = history[history.length - 1]
    if (!s) return
    if (s.kind === 'answer') {
      setDone((d) => d - 1)
      setRemaining((r) => r + 1)
    } else {
      setRemaining((r) => r - s.n)
    }
    setHistory((h) => h.slice(0, -1))
  }
  const reset = (): void => {
    setDone(3)
    setRemaining(2)
    setHistory([])
  }

  useStageKeydown((e) => {
    if (e.key === 'z' || e.key === 'Z') undo()
  })

  return (
    <Section
      id="count"
      title="计数跳动"
      desc="数字变化时上下滚动：答一张，已处理往上滚、还剩往下滚。"
      actions={
        <>
          <PressButton
            onClick={() => apply({ kind: 'answer' })}
            disabled={remaining <= 0}
            data-act="answer"
          >
            答一张
          </PressButton>
          <PressButton onClick={() => apply({ kind: 'arrive', n: 1 })} data-act="arrive">
            来一张新卡
          </PressButton>
          <PressButton onClick={() => apply({ kind: 'arrive', n: 10 })} data-act="arrive-10">
            一次来 10 张
          </PressButton>
          <PressButton tone="quiet" onClick={undo} disabled={history.length === 0} data-act="undo">
            撤销
          </PressButton>
          <PressButton tone="quiet" onClick={reset} data-act="count-reset">
            重置
          </PressButton>
        </>
      }
    >
      <Well>
        <div className="grid grid-cols-3 gap-3">
          <Tile caption="牌堆顶部">
            <ProgressCount done={done} remaining={remaining} className="text-aux text-ink-fg" />
          </Tile>
          <Tile caption="助手标记旁">
            <div className="flex items-center gap-2.5">
              <AssistantMark
                state={remaining > 0 ? 'waiting' : 'resting'}
                size={22}
                count={remaining}
                className="[--am-cutout:rgb(var(--ink-3))] dark:[--am-cutout:rgb(var(--ink-2))]"
              />
              <span className="text-meta text-ink-fg-1">
                {remaining > 0 ? (
                  <>
                    <CountSwap value={remaining} /> 件事需要我
                  </>
                ) : (
                  '没有事情在等'
                )}
              </span>
            </div>
          </Tile>
          <Tile caption="简报条">
            <span className="text-aux font-medium text-ink-fg">
              {remaining > 0 ? (
                <>
                  今天有 <CountSwap value={remaining} /> 件事需要我
                </>
              ) : (
                '今天没有事情在等'
              )}
            </span>
          </Tile>
        </div>
        <p className="mt-3 text-micro text-ink-fg-3">
          {m.reduced
            ? '减少动效：数字直接换，计数照常更新。'
            : '按 Z 撤销上一步（先点一下舞台空白处）。'}
        </p>
      </Well>
    </Section>
  )
}

function Tile({
  caption,
  children
}: {
  caption: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-[84px] flex-col justify-between rounded-[var(--r-card)] border border-ink-border/50 bg-ink-3 px-3 py-2.5 dark:border-ink-border/30 dark:bg-ink-2">
      <span className="text-micro text-ink-fg-3">{caption}</span>
      <div className="pt-2">{children}</div>
    </div>
  )
}
