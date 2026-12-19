// reveal：简报文字按段显现（GSAP 时间线）。每段 reveal.segment，相邻两段开始时间差 reveal.gap，
// 从下方 reveal.rise 升到原位，曲线 EASE_OUT。一旦点击或按键，立即全部显示。
// 减少动效：一次显示。
//
// GSAP 的写法要点：
// - 时长写 m.gsapSec(毫秒)：全局慢放已由 gsap.globalTimeline.timeScale 处理；
// - ease 写 m.gsapEase.*；
// - 用 useGSAP 的 scope，依赖里带上用到的令牌值，revertOnUpdate 让重播干净。

import { useRef } from 'react'

import { gsap, useGSAP } from '@shared/lib/gsap'

import { MORNING_BRIEFING } from '../../../fixtures'
import { useLabMotion, useStageKeydown } from '../../../lab'

const SEGMENTS = [
  MORNING_BRIEFING.headline + '。',
  ...MORNING_BRIEFING.top.map((t, i) => `${i + 1}. ${t.title}：${t.nextStep}。`)
]

export function RevealDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const scope = useRef<HTMLDivElement | null>(null)
  const tl = useRef<gsap.core.Timeline | null>(null)
  const { segment, gap, rise } = m.tokens.reveal

  useGSAP(
    () => {
      const els = gsap.utils.toArray<HTMLElement>('[data-seg]')
      if (m.reduced) {
        gsap.set(els, { opacity: 1, y: 0 })
        tl.current = null
        return
      }
      tl.current = gsap.timeline().fromTo(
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
    },
    {
      scope,
      dependencies: [playKey, m.reduced, segment, gap, rise, m.gsapSec],
      revertOnUpdate: true
    }
  )

  // 用户一旦点击或按键：立即全部显示
  const finish = (): void => {
    tl.current?.progress(1)
  }
  useStageKeydown(finish)

  return (
    <div
      ref={scope}
      onPointerDown={finish}
      className="w-full max-w-[300px] cursor-default space-y-1.5"
    >
      <p data-seg className="text-micro text-ink-fg-3">
        {MORNING_BRIEFING.date}
      </p>
      {SEGMENTS.map((s, i) => (
        <p
          key={i}
          data-seg
          className={i === 0 ? 'text-aux font-medium text-ink-fg' : 'text-meta text-ink-fg-1'}
        >
          {s}
        </p>
      ))}
    </div>
  )
}
