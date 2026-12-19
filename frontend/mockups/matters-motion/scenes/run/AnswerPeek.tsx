// 「去回答」：运行停在一张决策卡上时，步骤下面出现的入口。
// 产品里点它会跳到「需要我」牌堆里那张卡；原型里展开一张只读的卡片预览，
// 点「已回答」就当作在牌堆里答完了，运行接着往下走。

import { motion } from 'motion/react'

import { decisionById } from '../../fixtures'
import { useLabMotion } from '../../lab'

export interface AnswerPeekProps {
  decisionId: string
  onAnswered: () => void
}

export function AnswerPeek({ decisionId, onAnswered }: AnswerPeekProps): React.JSX.Element | null {
  const m = useLabMotion()
  const card = decisionById(decisionId)
  if (!card) return null
  return (
    <motion.div
      data-answer-peek=""
      className="mt-1.5 rounded-[var(--r-ctl)] border border-coral/35 bg-coral/[0.06] p-2.5"
      initial={{ opacity: 0, y: m.reduced ? 0 : 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={m.reduced ? m.fade : m.spring('panel')}
    >
      <p className="text-meta font-medium text-ink-fg">{card.question}</p>
      <p className="mt-0.5 text-micro text-ink-fg-2">{card.context[0]}</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="rounded-[var(--r-ctl)] bg-coral/15 px-1.5 py-0.5 text-micro text-ink-fg">
          推荐 · {card.recommended.label}
        </span>
        {card.options.map((o) => (
          <span
            key={o.id}
            className="rounded-[var(--r-ctl)] bg-ink-fg/6 px-1.5 py-0.5 text-micro text-ink-fg-2"
          >
            {o.label}
          </span>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          data-answered=""
          onClick={onAnswered}
          className="h-6 rounded-[var(--r-ctl)] bg-coral px-2.5 text-micro font-medium text-accent-fg transition-colors hover:bg-coral-hover"
        >
          已回答
        </button>
        <p className="min-w-0 flex-1 text-micro text-ink-fg-3">
          示意：产品里在「需要我」牌堆里作答，这里点「已回答」模拟答完。
        </p>
      </div>
    </motion.div>
  )
}
