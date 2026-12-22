// 系统通知横幅（spec §8.6）：标题就是决策卡的问题，按钮是推荐选项和「打开」。
//   - 专注或会议中：不显示内容预览，只写「有一件事需要我」，只有「打开」。
//   - 对外动作：通知里看不到全文，不给推荐选项，只有「打开」，写明要在 App 里发送。
//   - 停留 bannerHold 后自己收起（鼠标停在上面时不收）；卡在别处答掉了，横幅跟着收起。
// 进出场：从右缘滑入（panel 弹簧），收起时向右滑出并淡出；减少动效时只淡入淡出。

import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Info } from 'lucide-react'

import { AssistantMark } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { useKnobs, useLabMotion, useLabSequence } from '../../lab'
import type { DecisionCardModel } from '../deck/api'
import type { BannerModel } from './hub'
import { knobs } from './tokens'
import { BANNER, DESKTOP } from './ui'

export interface BannerProps {
  model: BannerModel
  card: DecisionCardModel
  onAct(optionId: string | 'open'): void
  onDismiss(reason: 'timeout'): void
}

export function NotificationBanner({
  model,
  card,
  onAct,
  onDismiss
}: BannerProps): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const seq = useLabSequence()
  const [hover, setHover] = useState(false)
  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss

  // 停留计时：悬停时不走
  useEffect(() => {
    if (hover) return
    return seq.after(k.bannerHold, () => dismissRef.current('timeout'))
  }, [hover, k.bannerHold, model.id, seq])

  const masked = model.masked
  const outbound = card.options.some((o) => o.role === 'outbound')
  const recommended = card.options.find((o) => o.id === card.recommendedId)
  const slide = m.reduced ? 0 : 36
  const t = m.reduced ? m.fade : { ...m.spring('panel'), opacity: m.tween('arm') }

  return (
    <motion.div
      role="alert"
      data-banner=""
      data-banner-masked={masked ? 'true' : 'false'}
      className="absolute z-40 rounded-[14px] border border-ink-border/60 bg-ink-2/95 p-3 shadow-[0_18px_40px_-16px_rgb(0_0_0/0.6)] backdrop-blur"
      style={{
        width: BANNER.width,
        right: DESKTOP.edge,
        top: DESKTOP.bar + 8,
        ['--aa-cutout' as string]: 'rgb(var(--ink-2))'
      }}
      initial={{ opacity: 0, x: slide }}
      animate={{ opacity: 1, x: 0 }}
      exit={{
        opacity: 0,
        x: slide,
        transition: m.reduced ? m.fade : m.tween('throw', { ease: 'out' })
      }}
      transition={t}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
    >
      <div className="flex gap-3">
        <span className="mt-0.5 shrink-0">
          <AssistantMark state="waiting" size={32} still />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 text-micro text-ink-fg-3">
            <span className="font-medium text-ink-fg-2">MailAgent</span>
            <span>· 现在</span>
          </p>
          <p
            className="mt-0.5 line-clamp-2 text-aux font-semibold text-ink-fg"
            data-banner-title=""
          >
            {masked ? '有一件事需要我' : card.title}
          </p>
          <p className="mt-0.5 truncate text-meta text-ink-fg-2" data-banner-body="">
            {masked
              ? '专注或会议中，不显示内容预览'
              : `${card.source.matterTitle} · ${card.source.via}`}
          </p>
        </div>
      </div>

      {outbound && !masked ? (
        <p className="mt-2 flex items-center gap-1.5 text-micro text-ink-fg-3">
          <Info size={12} className="shrink-0" aria-hidden />
          要发送，请打开后看过全文再按
        </p>
      ) : null}
      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <AnimatePresence initial={false}>
          {masked || outbound || !recommended ? null : (
            <motion.span
              key="primary"
              exit={{ opacity: 0, transition: m.fade }}
              data-banner-primary=""
            >
              <BannerButton primary onClick={() => onAct(recommended.id)}>
                {recommended.label}
              </BannerButton>
            </motion.span>
          )}
        </AnimatePresence>
        <BannerButton onClick={() => onAct('open')}>打开</BannerButton>
      </div>
    </motion.div>
  )
}

function BannerButton({
  primary,
  onClick,
  children
}: {
  primary?: boolean
  onClick(): void
  children: React.ReactNode
}): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.button
      type="button"
      onClick={onClick}
      whileTap={m.reduced ? undefined : { scale: m.tokens.press.scale }}
      transition={m.spring('press')}
      className={cn(
        'inline-flex h-7 items-center rounded-[var(--r-ctl)] px-3 text-meta font-medium',
        primary ? 'dk-cta' : 'bg-ink-fg/[0.07] text-ink-fg hover:bg-ink-fg/[0.11]'
      )}
    >
      {children}
    </motion.button>
  )
}
