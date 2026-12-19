// 图鉴里的一个条目：名称、用途、当前值、最小演示、减少动效时的替代、各自的重播。

import { RotateCcw, SlidersHorizontal } from 'lucide-react'

import {
  type CoreTokenName,
  TOKEN_DEF_BY_NAME,
  summarizeToken,
  useLabMotion,
  useTuneToken
} from '../../lab'
import { usePlayback } from './usePlayback'

export interface TokenCardProps {
  name: CoreTokenName
  /** 演示用的技术，例如「motion 弹簧」「GSAP 时间线」 */
  tech: string
  /** 减少动效时的替代表现（spec §8.10） */
  reducedNote: string
  /** 演示下方的操作提示 */
  hint?: string
  children(playKey: number): React.ReactNode
}

export function TokenCard({
  name,
  tech,
  reducedNote,
  hint,
  children
}: TokenCardProps): React.JSX.Element {
  const m = useLabMotion()
  const tune = useTuneToken()
  const def = TOKEN_DEF_BY_NAME[name]
  // 令牌值、速度、减少动效变了就自动重播；deal 的弹簧来自 layout，一起算上。
  const { playKey, replay } = usePlayback([
    m.tokens[name],
    name === 'deal' ? m.tokens.layout : null,
    m.speed,
    m.reduced
  ])

  return (
    <article className="flex flex-col rounded-[var(--r-card)] border border-ink-border/70 bg-ink-3 dark:border-ink-border/40 dark:bg-ink-2">
      <header className="flex items-start gap-2 px-4 pt-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <h2 className="font-mono text-aux font-semibold text-ink-fg">{name}</h2>
            <span className="truncate text-meta text-ink-fg-2">{def.use}</span>
          </div>
          <p
            className="mt-0.5 font-mono text-micro text-ink-fg-3"
            title={`现有对应：${def.source}`}
          >
            {summarizeToken(name, m.tokens)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => tune(name)}
          className="flex h-6 shrink-0 items-center gap-1 rounded-[var(--r-ctl)] px-1.5 text-micro text-ink-fg-3 hover:bg-ink-3 hover:text-ink-fg"
          title="在调参面板里打开这一组"
        >
          <SlidersHorizontal size={12} />
          调参
        </button>
      </header>

      <div className="tk-demo mx-3 mt-3 rounded-[var(--r-ctl)] bg-ink-1 dark:bg-ink-0/70">
        {children(playKey)}
      </div>

      <footer className="flex items-end gap-3 px-4 pb-3 pt-2.5">
        <div className="min-w-0 flex-1 space-y-0.5">
          {hint ? <p className="text-micro text-ink-fg-2">{hint}</p> : null}
          <p className="text-micro text-ink-fg-3">
            <span className={m.reduced ? 'text-coral' : undefined}>减少动效时</span>：{reducedNote}
          </p>
          <p className="text-micro text-ink-fg-3">{tech}</p>
        </div>
        <button
          type="button"
          onClick={replay}
          className="flex h-7 shrink-0 items-center gap-1 rounded-[var(--r-ctl)] border border-ink-border/70 px-2 text-meta text-ink-fg-1 hover:bg-ink-3 dark:border-ink-border/50"
        >
          <RotateCcw size={12} />
          重播
        </button>
      </footer>
    </article>
  )
}
