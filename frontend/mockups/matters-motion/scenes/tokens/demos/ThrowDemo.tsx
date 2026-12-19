// throw：卡片抛出。拖动松手时继承拖动速度（时长夹在 throw.min 到 throw.max），
// 键盘触发固定 throw.key，曲线 EASE_OUT。抛出后下一张升起（layout 弹簧）。
// 动画期间再按键：当前这张直接跳到终态，下一张立刻接着抛，不排队、不吞键。
// 减少动效：120 ms 淡出，下一张 120 ms 淡入；不能拖。

import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  type AnimationPlaybackControls,
  animate,
  motion,
  useMotionValue,
  useTransform
} from 'motion/react'

import { DECK_DECISIONS, type DecisionCard, formatAgo } from '../../../fixtures'
import { useKnobs, useLabMotion, useLabSequence, useStageKeydown } from '../../../lab'
import { knobs } from '../tokens'

const POOL = DECK_DECISIONS.slice(0, 4)
const PEEK_Y = 8
const PEEK_SCALE = 0.04

interface Item {
  key: string
  card: DecisionCard
}

interface TopHandle {
  /** 抛出；正在飞的那张会先直接到终态。返回 false 表示这次按键要交给下一张 */
  throwKey(dir: 1 | -1): boolean
}

function CardFace({ card }: { card: DecisionCard }): React.JSX.Element {
  return (
    <div className="h-[104px] rounded-[var(--r-card)] border border-ink-border/60 bg-ink-3 p-3 shadow-[0_6px_18px_-10px_rgb(0_0_0/0.4)]">
      <p className="truncate text-micro text-ink-fg-3">
        {card.source.matter} · {formatAgo(card.source.minutesAgo)}
      </p>
      <p className="mt-1 line-clamp-2 text-aux font-medium text-ink-fg">{card.question}</p>
      <p className="mt-1.5 text-micro text-ink-fg-2">
        推荐：<span className="text-coral">{card.recommended.label}</span>
      </p>
    </div>
  )
}

function TopCard({
  card,
  handleRef,
  onThrown,
  onReport
}: {
  card: DecisionCard
  handleRef: React.Ref<TopHandle>
  onThrown(): void
  onReport(text: string): void
}): React.JSX.Element {
  const m = useLabMotion()
  const { dragThreshold } = useKnobs(knobs)
  const x = useMotionValue(0)
  const opacity = useMotionValue(1)
  const rotate = useTransform(x, [-260, 260], [-5, 5])
  const toRight = useTransform(x, [0, dragThreshold], [0, 1])
  const toLeft = useTransform(x, [-dragThreshold, 0], [1, 0])
  const flying = useRef<AnimationPlaybackControls | null>(null)
  const el = useRef<HTMLDivElement | null>(null)

  const fly = (dir: 1 | -1, velocity?: number): boolean => {
    if (flying.current) {
      flying.current.complete()
      return false
    }
    const width = el.current?.parentElement?.parentElement?.clientWidth ?? 320
    const target = dir * (width + 40)
    const distance = Math.abs(target - x.get())
    // 往回甩的速度不算数
    const v = velocity !== undefined && Math.sign(velocity) === dir ? velocity : undefined
    let controls: AnimationPlaybackControls
    if (m.reduced) {
      controls = animate(opacity, 0, m.fade)
      onReport('减少动效 · 淡出 120 ms')
    } else {
      const ms = Math.round(m.throwMs(distance, v))
      controls = animate(x, target, m.throwTransition(distance, v))
      onReport(
        v === undefined ? `键盘 · ${ms} ms` : `拖动 ${Math.round(Math.abs(v))} px/s · ${ms} ms`
      )
    }
    flying.current = controls
    void controls.finished.then(() => {
      flying.current = null
      onThrown()
    })
    return true
  }

  useImperativeHandle(handleRef, () => ({ throwKey: (dir) => fly(dir) }))

  return (
    <motion.div
      ref={el}
      drag={m.reduced ? false : 'x'}
      dragMomentum={false}
      style={{ x, rotate, opacity }}
      onDragEnd={(_, info) => {
        const off = x.get()
        if (Math.abs(off) > dragThreshold) fly(off > 0 ? 1 : -1, info.velocity.x)
        else animate(x, 0, m.spring('layout')) // 没过阈值：弹回
      }}
      className="relative cursor-grab touch-none active:cursor-grabbing"
    >
      <CardFace card={card} />
      {/* 拖动过程中边缘着色，并写出将要执行的动作 */}
      <motion.div
        style={{ opacity: toRight }}
        className="pointer-events-none absolute inset-0 rounded-[var(--r-card)] shadow-[inset_0_0_0_1.5px_rgb(var(--c-accent))]"
      >
        <span className="absolute left-1/2 top-2 -translate-x-1/2 rounded-full bg-coral px-2 text-micro leading-5 text-accent-fg">
          {card.recommended.label}
        </span>
      </motion.div>
      <motion.div
        style={{ opacity: toLeft }}
        className="pointer-events-none absolute inset-0 rounded-[var(--r-card)] shadow-[inset_0_0_0_1.5px_rgb(var(--ink-fg-3))]"
      >
        <span className="absolute left-1/2 top-2 -translate-x-1/2 rounded-full bg-ink-5 px-2 text-micro leading-5 text-ink-fg">
          放一边
        </span>
      </motion.div>
    </motion.div>
  )
}

export function ThrowDemo({ playKey }: { playKey: number }): React.JSX.Element {
  const m = useLabMotion()
  const seq = useLabSequence()
  const [items, setItems] = useState<Item[]>(() =>
    POOL.map((card) => ({ key: `${card.id}#0`, card }))
  )
  const [report, setReport] = useState('')
  const serial = useRef(1)
  const top = useRef<TopHandle | null>(null)
  const pending = useRef<1 | -1 | null>(null)

  const onThrown = (): void => {
    setItems(([first, ...rest]) => [
      ...rest,
      { key: `${first!.card.id}#${serial.current++}`, card: first!.card }
    ])
  }

  const throwBy = (dir: 1 | -1): void => {
    if (!top.current) return
    if (!top.current.throwKey(dir)) pending.current = dir
  }

  // 上一张刚飞完、下一张挂上：把动画期间按下的那一次交给它
  useEffect(() => {
    if (pending.current && top.current) {
      const dir = pending.current
      pending.current = null
      top.current.throwKey(dir)
    }
  }, [items])

  useStageKeydown((e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      throwBy(e.key === 'ArrowRight' ? 1 : -1)
    }
  })

  // 重播：用键盘时长抛一张
  useEffect(() => {
    seq.run(async ({ wait }) => {
      await wait(500)
      top.current?.throwKey(1)
    })
  }, [playKey, seq])

  return (
    <div className="flex w-full flex-col items-center gap-2">
      <div className="relative h-[124px] w-full max-w-[290px]">
        {items
          .slice(0, 3)
          .map((item, i) => (
            <motion.div
              key={item.key}
              className="absolute inset-x-0 top-0"
              style={{ zIndex: 10 - i }}
              initial={{ opacity: 0, y: 2 * PEEK_Y, scale: 1 - 2 * PEEK_SCALE }}
              animate={{
                opacity: m.reduced ? (i === 0 ? 1 : 0) : 1,
                y: i * PEEK_Y,
                scale: 1 - i * PEEK_SCALE
              }}
              transition={m.reduced ? m.fade : m.spring('layout')}
            >
              {i === 0 ? (
                <TopCard
                  card={item.card}
                  handleRef={top}
                  onThrown={onThrown}
                  onReport={setReport}
                />
              ) : (
                <CardFace card={item.card} />
              )}
            </motion.div>
          ))
          .reverse()}
      </div>
      <p className="h-4 font-mono text-micro text-ink-fg-3">{report ? `上次：${report}` : ' '}</p>
    </div>
  )
}
