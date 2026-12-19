// 快速添加：托盘弹窗底部的输入框，和全局快捷键呼出的悬浮输入条，用的是同一个输入框。
// 提交就是「交给助手一件事」，助手开始做。

import { useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { CornerDownLeft, Plus } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'
import { HOTKEYS, Kbd } from './ui'

export function QuickAddField({
  onSubmit,
  onEscape,
  autoFocus = false,
  hotkey = false,
  className
}: {
  onSubmit(text: string): void
  onEscape?(): void
  autoFocus?: boolean
  /** 右侧显示呼出它的快捷键 */
  hotkey?: boolean
  className?: string
}): React.JSX.Element {
  const [text, setText] = useState('')
  const ref = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true })
  }, [autoFocus])
  const ready = text.trim().length > 0
  const submit = (): void => {
    if (!ready) return
    onSubmit(text.trim())
    setText('')
  }
  return (
    <div
      className={cn(
        'flex h-9 items-center gap-2 rounded-[var(--r-ctl)] bg-ink-fg/[0.06] px-2.5 focus-within:bg-ink-fg/[0.09] focus-within:outline focus-within:outline-2 focus-within:outline-[rgb(var(--c-accent)/0.55)]',
        className
      )}
      data-quick-add=""
    >
      <Plus size={14} className="shrink-0 text-ink-fg-3" aria-hidden />
      <input
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            onEscape?.()
          }
          e.stopPropagation()
        }}
        placeholder="写下要交给助手的事"
        aria-label="快速添加"
        className="min-w-0 flex-1 bg-transparent text-meta text-ink-fg outline-none placeholder:text-ink-fg-3"
      />
      {ready ? (
        <button
          type="button"
          onClick={submit}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-1.5 text-micro font-medium text-coral hover:bg-coral/10"
        >
          交给助手
          <CornerDownLeft size={11} aria-hidden />
        </button>
      ) : hotkey ? (
        <span className="flex shrink-0 items-center gap-0.5 text-ink-fg-3">
          {HOTKEYS.quick.map((k) => (
            <Kbd key={k} className="bg-transparent px-0.5 text-ink-fg-3">
              {k}
            </Kbd>
          ))}
        </span>
      ) : null}
    </div>
  )
}

/** 全局快捷键呼出的悬浮输入条：在桌面上方居中，panel 弹簧弹出 */
export function QuickAddPanel({
  onSubmit,
  onClose
}: {
  onSubmit(text: string): void
  onClose(): void
}): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.div
      role="dialog"
      aria-label="快速添加"
      className="absolute left-1/2 top-[84px] z-40 w-[440px] -ml-[220px] rounded-[var(--r-pop)] border border-ink-border/60 bg-ink-2 p-2 shadow-[0_18px_40px_-18px_rgb(0_0_0/0.6)]"
      initial={m.reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={m.reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -4 }}
      transition={m.reduced ? m.fade : { ...m.spring('panel'), opacity: m.tween('arm') }}
      data-quick-panel=""
    >
      <QuickAddField
        autoFocus
        onSubmit={(t) => {
          onSubmit(t)
          onClose()
        }}
        onEscape={onClose}
      />
      <p className="mt-1.5 px-1 text-micro text-ink-fg-3">
        回车交给助手，Esc 关闭。一次可以写几件事，助手会拆成任务。
      </p>
    </motion.div>
  )
}
