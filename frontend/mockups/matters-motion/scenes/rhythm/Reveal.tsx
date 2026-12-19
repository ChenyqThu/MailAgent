// 按段显现（spec §8.7）：文字按段依次出现，每段 reveal.segment、相邻两段开始时间差 reveal.gap、
// 从下方 reveal.rise 升到原位。用户一旦滚动、按键或点击，立即全部显示。
// 减少动效：一次显示，随后照样回报一次完成（每个 playKey 一次，卸载后不回报），
// 调用方不用为减少动效另写一套「已读」的补记。
//
//   <Reveal playKey={n} onSkip={…} onComplete={…}>
//     <RevealSegment>第一段</RevealSegment>
//     <RevealSegment as="li">第二段</RevealSegment>
//   </Reveal>
//
// 段 = 带 data-reveal 属性的元素（RevealSegment 只是替人写好这个属性）。
// 受控：skipped 传 true 立即全部显示；disabled 为 true 时不播，直接显示。
// 重播：playKey 变了就重来。段落集合在一次播放里不变；内容换了请同时换 playKey。

import { useRef, useState } from 'react'

import { gsap, useGSAP } from '@shared/lib/gsap'

import { useLabMotion } from '../../lab'

export type RevealSkipReason = 'key' | 'pointer' | 'wheel' | 'scroll' | 'touch'

export interface RevealProps {
  /** 变化即重播，缺省 0 */
  playKey?: number
  /** 受控：true 立即全部显示。不传则由组件自己记住这一轮有没有被跳过 */
  skipped?: boolean
  /** 不播，直接显示全部（例如这一份简报已经读过） */
  disabled?: boolean
  /** 用户跳过时调用，reason 是触发它的操作 */
  onSkip?: (reason: RevealSkipReason) => void
  /** 播完时调用（被跳过、被禁用时不调用）。减少动效下内容一次显示后调用一次，每个 playKey 只调一次 */
  onComplete?: () => void
  className?: string
  children?: React.ReactNode
}

export function Reveal({
  playKey = 0,
  skipped,
  disabled = false,
  onSkip,
  onComplete,
  className,
  children
}: RevealProps): React.JSX.Element {
  const m = useLabMotion()
  const scope = useRef<HTMLDivElement | null>(null)
  const tl = useRef<gsap.core.Timeline | null>(null)
  // 内部的「已跳过」带上 playKey：重播（playKey 变）时自动失效，不需要额外的重置。
  const [inner, setInner] = useState<{ key: number; skipped: boolean }>({
    key: playKey,
    skipped: false
  })
  const isSkipped = skipped ?? (inner.key === playKey && inner.skipped)
  const cbs = useRef({ onSkip, onComplete })
  cbs.current = { onSkip, onComplete }
  // 减少动效分支已经回报过完成的 playKey：effect 因别的依赖重跑时不重复回报
  const reportedKey = useRef<number | null>(null)
  const { segment, gap, rise } = m.tokens.reveal

  useGSAP(
    () => {
      const els = gsap.utils.toArray<HTMLElement>('[data-reveal]')
      if (els.length === 0) return
      if (m.reduced || disabled || isSkipped) {
        gsap.set(els, { opacity: 1, y: 0 })
        tl.current = null
        if (m.reduced && !disabled && !isSkipped && reportedKey.current !== playKey) {
          // 晚一拍再回报：不在提交阶段里直接改父组件的状态；卸载或重跑时取消，不会在卸载后调用
          let alive = true
          queueMicrotask(() => {
            if (!alive || reportedKey.current === playKey) return
            reportedKey.current = playKey
            cbs.current.onComplete?.()
          })
          return () => {
            alive = false
          }
        }
        return
      }

      const doc = scope.current?.ownerDocument ?? document
      const detach: Array<() => void> = []
      const stopListening = (): void => {
        detach.splice(0).forEach((fn) => fn())
      }

      const timeline = gsap.timeline({
        onComplete: () => {
          tl.current = null
          stopListening()
          cbs.current.onComplete?.()
        }
      })
      timeline.fromTo(
        els,
        { opacity: 0, y: rise },
        {
          opacity: 1,
          y: 0,
          duration: m.gsapSec(segment),
          stagger: m.gsapSec(gap),
          ease: m.gsapEase.out
        }
      )
      tl.current = timeline

      // 一旦滚动、按键或点击：立即全部显示（不排队、不等动画播完）
      const skip = (reason: RevealSkipReason) => (): void => {
        const t = tl.current
        if (!t) return
        tl.current = null
        stopListening()
        t.eventCallback('onComplete', null)
        t.progress(1)
        setInner({ key: playKey, skipped: true })
        cbs.current.onSkip?.(reason)
      }
      const listen = (type: string, reason: RevealSkipReason, capture = true): void => {
        const handler = skip(reason)
        doc.addEventListener(type, handler, { capture, passive: true })
        detach.push(() => doc.removeEventListener(type, handler, { capture }))
      }
      const onKey = (e: KeyboardEvent): void => {
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
        skip('key')()
      }
      doc.addEventListener('keydown', onKey, true)
      detach.push(() => doc.removeEventListener('keydown', onKey, true))
      listen('pointerdown', 'pointer')
      listen('wheel', 'wheel')
      listen('touchmove', 'touch')
      listen('scroll', 'scroll')

      return stopListening
    },
    {
      scope,
      dependencies: [
        playKey,
        m.reduced,
        disabled,
        isSkipped,
        segment,
        gap,
        rise,
        m.gsapSec,
        m.gsapEase
      ],
      revertOnUpdate: true
    }
  )

  return (
    <div ref={scope} className={className}>
      {children}
    </div>
  )
}

export interface RevealSegmentProps extends React.HTMLAttributes<HTMLElement> {
  as?: React.ElementType
}

/** 一段：显现的最小单位。 */
export function RevealSegment({
  as: Tag = 'div',
  children,
  ...rest
}: RevealSegmentProps): React.JSX.Element {
  return (
    <Tag data-reveal="" {...rest}>
      {children}
    </Tag>
  )
}
