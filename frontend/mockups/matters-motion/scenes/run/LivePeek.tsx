// 「看它在做什么」的浮层：Browser Use 和 Computer Use 步骤的实时观看。
// 入口按钮在共享步骤流里（onWatchLive），浮层由运行面板经 renderStepExtra 挂在那一步下面。
// 产品里点开是已有的 Computer Use 浮层；原型里是一个示意用的小浮层，占位画面，明说是示意。
// 浮层里没有任何循环动画（全页的循环只留给步骤的环和一处流光）。

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { X } from 'lucide-react'

import { SwapLine } from '@shared/agent-activity'

import { useLabMotion } from '../../lab'

export interface LivePeekProps {
  /** 工具的显示名，例如 Browser Use */
  tool: string
  /** 当前工作说明，显示在画面下方 */
  work: string
  /** 所在步骤：点这一步自己的入口按钮不算点在外面，交给按钮去开合 */
  stepId: string
  onClose: () => void
  /** 画面里的地址或窗口名 */
  target?: string
}

export function LivePeek({
  tool,
  work,
  stepId,
  onClose,
  target
}: LivePeekProps): React.JSX.Element {
  const m = useLabMotion()
  const root = useRef<HTMLDivElement | null>(null)
  // 贴在这一步的入口按钮下方、右边缘对齐按钮（浮层定位相对步骤那一行的 li）
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null)
  useLayoutEffect(() => {
    const row = root.current?.closest<HTMLElement>('[data-step-id]')
    const trigger = row?.querySelector<HTMLElement>('[data-live-peek-trigger]')
    if (!row || !trigger) return
    const r = row.getBoundingClientRect()
    const b = trigger.getBoundingClientRect()
    setAnchor({ top: b.bottom - r.top, right: r.right - b.right })
  }, [])

  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      const el = e.target as Element
      if (root.current?.contains(el)) return
      const trigger = el.closest('[data-live-peek-trigger]')
      if (trigger && trigger.closest('[data-step-id]')?.getAttribute('data-step-id') === stepId) {
        return
      }
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose, stepId])

  return (
    <motion.div
      ref={root}
      data-live-peek=""
      role="dialog"
      aria-label={`${tool} 实时画面（示意）`}
      // 量到入口按钮之前先按标题行的版面估一个位置（行高 24，标题行从 6 起）
      className="absolute right-0 top-[30px] z-30 mt-1.5 w-[300px] overflow-hidden rounded-[var(--r-pop)] border border-ink-border/60 bg-ink-3 shadow-[0_10px_28px_-10px_rgb(0_0_0/0.5)] dark:bg-ink-2"
      style={{ transformOrigin: 'top right', ...anchor }}
      initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
      transition={m.reduced ? m.fade : m.spring('panel')}
    >
      <div className="flex items-center gap-2 border-b border-ink-border/40 px-3 py-2">
        <span className="text-meta font-medium text-ink-fg">{tool}</span>
        <span className="rounded-[4px] bg-ink-fg/8 px-1 text-micro text-ink-fg-2">示意</span>
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="ml-auto grid h-5 w-5 place-items-center rounded-[var(--r-ctl)] text-ink-fg-3 hover:bg-ink-fg/5 hover:text-ink-fg"
        >
          <X size={12} />
        </button>
      </div>
      <div className="p-3">
        {/* 占位画面：浏览器窗口的轮廓，不是真实内容 */}
        <div className="overflow-hidden rounded-[var(--r-ctl)] border border-ink-border/50 bg-ink-1 dark:bg-ink-0/70">
          <div className="flex items-center gap-1.5 border-b border-ink-border/40 px-2 py-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-ink-fg-3/50" />
            <span className="h-1.5 w-1.5 rounded-full bg-ink-fg-3/50" />
            <span className="h-1.5 w-1.5 rounded-full bg-ink-fg-3/50" />
            <span className="ml-1 min-w-0 flex-1 truncate rounded-[4px] bg-ink-fg/6 px-1.5 text-micro text-ink-fg-3">
              {target ?? 'mailagent://browser/board/weekly'}
            </span>
          </div>
          <div className="grid h-[104px] grid-cols-[1fr_1.4fr] gap-2 p-2.5">
            <div className="space-y-1.5">
              <div className="h-2 w-3/4 rounded-[3px] bg-ink-fg/10" />
              <div className="h-2 w-1/2 rounded-[3px] bg-ink-fg/10" />
              <div className="h-2 w-2/3 rounded-[3px] bg-ink-fg/10" />
              <div className="h-2 w-3/5 rounded-[3px] bg-ink-fg/10" />
            </div>
            <div className="flex items-end gap-1.5 rounded-[var(--r-ctl)] bg-ink-fg/5 p-2">
              {[40, 62, 48, 74, 58, 86, 66].map((h, i) => (
                <span
                  key={i}
                  className="flex-1 rounded-t-[3px] bg-coral/45"
                  style={{ height: `${h}%` }}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <SwapLine text={work} className="min-w-0 flex-1" tone="default" />
        </div>
        <p className="mt-1 text-micro text-ink-fg-3">
          示意画面，不是实时内容。产品里这里是已有的 Computer Use 浮层。
        </p>
      </div>
    </motion.div>
  )
}
