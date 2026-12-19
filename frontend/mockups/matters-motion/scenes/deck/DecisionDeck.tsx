// 「需要我」牌堆（spec §8.3、§8.4）。只负责界面：订阅 store 的状态和事件，把事件翻译成动画。
// 真人的键盘、点击、拖动和外部自动演示都调 store 的同一组动作，所以界面上看到的完全一致。
//
// 动画分工（spec §8.11）：
//   - 抛出（throw）：motion 的 animate()，拖动松手时继承速度，键盘固定时长，EASE_OUT；
//     飞行途中淡出，所以不会在舞台边缘被硬切。
//   - 补位（layout）：后面的牌升到前牌位置，layout 弹簧；撤销回来用 panel 弹簧。
//   - 按下（press）、计数跳动（swap）、待确认（arm）：在牌面组件里。
// 动画期间再按键：settle() 先把所有在跑的动画直接跳到终态，再开始新动作，不排队、不吞键。
// 减少动效（spec §8.10）：抛出和升起换成 120 ms 淡出淡入；拖动照常可用，松手后淡出代替抛出。

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type AnimationPlaybackControls,
  AnimatePresence,
  type MotionValue,
  type Transition,
  animate,
  motion,
  useDragControls,
  useMotionValue,
  useMotionValueEvent,
  useTransform
} from 'motion/react'

import { cn } from '@shared/lib/cn'

import type { DecisionOption } from '../../fixtures'
import { useFocusStage, useKnobs, useLabMotion, useStageKeydown } from '../../lab'
import { AssistantMark } from '../../parts/AssistantMark'
import { type CardDensity, DecisionCardView } from './DecisionCardView'
import { type DeckDirection, type DeckEntry, type DragRelease, orderedOptions } from './model'
import { type DeckState, type DeckStore, draftsOf, picksOf } from './store'
import { knobs } from './tokens'
import { UndoTray } from './UndoBar'
import './deck.css'
import { useDeckEvents, useDeckState } from './useDeck'

// ── 键盘 ──────────────────────────────────────────────────────────────────

/**
 * 牌堆的键盘映射（spec §8.3）：J / K 切换，数字键选项，Enter 推荐项，E 改一下，S 放一边，
 * Z 撤销，Esc 退出待确认。处理了返回 true（调用方应 preventDefault）。按住不放的自动重复不算。
 */
export function handleDeckKey(store: DeckStore, e: KeyboardEvent): boolean {
  if (e.repeat) return false
  const via = 'key' as const
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  switch (key) {
    case 'j':
      store.next({ via })
      return true
    case 'k':
      store.prev({ via })
      return true
    case 'Enter':
      store.primary({ via })
      return true
    case 'e':
      store.edit()
      return true
    case 's':
      store.setAside({ via })
      return true
    case 'z':
      store.undo({ via })
      return true
    case 'Escape':
      store.escape()
      return true
    default:
      if (/^[1-9]$/.test(key)) {
        store.pickIndex(Number(key), { via })
        return true
      }
      return false
  }
}

// ── 几何 ──────────────────────────────────────────────────────────────────

interface Geometry {
  width: number
  height: number
  peekOffset: number
  peekScale: number
  threshold: number
  tilt: number
  travel: number
}

interface Pose {
  y: number
  scale: number
  veil: number
  opacity: number
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/** 第 slot 张的姿态：每张下移 peekOffset、缩小 peekScale；第 4 张起不可见 */
function poseOf(slot: number, g: Geometry): Pose {
  const s = Math.min(slot, 3)
  return {
    y: s * g.peekOffset,
    scale: 1 - s * g.peekScale,
    veil: slot === 0 ? 0 : slot === 1 ? 0.28 : 0.42,
    opacity: slot <= 2 ? 1 : 0
  }
}

/** 倾斜跟着横向位移走：阈值内线性，过了阈值变缓，最多两倍 */
function tiltOf(x: number, g: Geometry): number {
  if (g.threshold <= 0 || g.tilt === 0) return 0
  const r = Math.abs(x) / g.threshold
  const k = r <= 1 ? r : Math.min(2, 1 + (r - 1) * 0.35)
  return Math.sign(x) * k * g.tilt
}

// ── 动画登记：settle() 让在跑的动画直接到终态 ─────────────────────────────

interface Registry {
  track(c: AnimationPlaybackControls): AnimationPlaybackControls
  settle(): void
}

function useRegistry(): Registry {
  const running = useRef(new Set<AnimationPlaybackControls>())
  return useMemo<Registry>(
    () => ({
      track(c) {
        running.current.add(c)
        void c.finished.then(
          () => running.current.delete(c),
          () => running.current.delete(c)
        )
        return c
      },
      settle() {
        const list = [...running.current]
        running.current.clear()
        for (const c of list) c.complete()
      }
    }),
    []
  )
}

// ── 进场提示：事件先到，界面重渲染时按提示决定新挂上的牌从哪里来 ─────────────

type EnterHint =
  | { kind: 'deal'; index: number }
  | { kind: 'return'; dir: DeckDirection }
  | { kind: 'from-top' }

// ── 一张在牌堆里的牌 ──────────────────────────────────────────────────────

interface FaceProps {
  entry: DeckEntry
  state: DeckState
  density: CardDensity
  height: number
  interactive: boolean
  pressed: string | null
  washKey?: number
}

/** 从状态里取出一张牌当前该怎么画（飞出去的牌也用它拍一张快照） */
function faceProps({ entry, state, density, height, interactive, pressed, washKey }: FaceProps) {
  const drafts = draftsOf(state, entry)
  return {
    card: entry.card,
    density,
    height,
    interactive,
    armed: state.armed?.key === entry.key,
    editing: state.editing?.key === entry.key ? state.editing.mode : null,
    rejudging: Boolean(state.rejudging[entry.key]),
    pressed,
    expanded: Boolean(state.expanded[entry.key]),
    pickMode: Boolean(state.pickMode[entry.key]),
    picks: picksOf(state, entry),
    drafts,
    draftEdited: drafts.some((d) => state.draftEdits[`${entry.key}/${d.id}`] !== undefined),
    ask: state.asks[entry.key],
    washKey
  }
}

type Snapshot = ReturnType<typeof faceProps>

interface StackCardProps {
  entry: DeckEntry
  slot: number
  state: DeckState
  store: DeckStore
  geo: Geometry
  density: CardDensity
  registry: Registry
  hints: Map<string, EnterHint>
  pressed: string | null
  washKey?: number
  onAfterClick(): void
  /** 按下牌面开始拖动时把焦点还给舞台 */
  onGrab(): void
}

function StackCard({
  entry,
  slot,
  state,
  store,
  geo,
  density,
  registry,
  hints,
  pressed,
  washKey,
  onAfterClick,
  onGrab
}: StackCardProps): React.JSX.Element {
  const m = useLabMotion()
  const front = slot === 0
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const scale = useMotionValue(1)
  const opacity = useMotionValue(0)
  const veil = useMotionValue(0)
  const rotate = useTransform(x, (v) => tiltOf(v, geo))
  const dragControls = useDragControls()
  const prevSlot = useRef<number | null>(null)
  const geoRef = useRef(geo)
  geoRef.current = geo

  // 进场与补位
  useLayoutEffect(() => {
    const g = geoRef.current
    const to = poseOf(slot, g)
    const hint = hints.get(entry.key)
    hints.delete(entry.key)
    const run = (mv: MotionValue<number>, v: number, t: Transition): void => {
      registry.track(animate(mv, v, t))
    }
    const settleTo = (p: Pose): void => {
      y.set(p.y)
      scale.set(p.scale)
      veil.set(p.veil)
    }
    // 动画的起点：用 jump 瞬移过去，不把这一下算成速度带进后面的弹簧
    // （用 set 时「调到最前」从上方落下会先冲高几十像素，盖住牌堆上方的标题）
    const startFrom = (p: Pose): void => {
      y.jump(p.y, false)
      scale.jump(p.scale, false)
      veil.jump(p.veil, false)
    }
    const mounting = prevSlot.current === null
    const changed = prevSlot.current !== slot
    prevSlot.current = slot
    if (!mounting && !changed && !hint) {
      // 只有几何变了（调参）：直接到位
      settleTo(to)
      opacity.set(to.opacity)
      return
    }

    if (m.reduced) {
      // 减少动效：不位移，姿态直接到位；新到前牌的淡入（与飞走那张的淡出叠成交叉淡化）
      settleTo(to)
      x.set(0)
      const fadeIn = mounting || (slot === 0 && changed) || hint !== undefined
      if (fadeIn && to.opacity > 0) {
        opacity.set(0)
        run(opacity, to.opacity, m.fade)
      } else {
        opacity.set(to.opacity)
      }
      return
    }

    if (hint?.kind === 'deal') {
      startFrom({ ...to, y: to.y + 18 })
      opacity.set(0)
      const t = m.deal(hint.index)
      run(y, to.y, t)
      run(
        opacity,
        to.opacity,
        m.tween(m.tokens.throw.key, { ease: 'out', delay: m.dealDelay(hint.index) ?? 0 })
      )
      return
    }
    if (hint?.kind === 'return') {
      // 撤销：从抛出的方向飞回前牌
      const dir = hint.dir === 'right' ? 1 : -1
      startFrom(to)
      x.jump(dir * g.width * 0.55, false)
      opacity.set(0)
      run(x, 0, m.spring('panel'))
      run(opacity, to.opacity, m.tween(m.tokens.throw.key * 0.6, { ease: 'out' }))
      return
    }
    if (hint?.kind === 'from-top') {
      // K / 调到最前：从上方落到前牌位置
      startFrom({ ...to, y: to.y - 16 })
      x.jump(0, false)
      opacity.set(0)
      run(y, to.y, m.spring('panel'))
      run(opacity, to.opacity, m.tween(m.tokens.throw.key * 0.6, { ease: 'out' }))
      return
    }
    if (mounting) {
      // 新露出来的牌：从更深一层浮上来（加到底部的新卡只淡入，不碰前牌）
      const from = poseOf(slot + 1, g)
      startFrom({ ...from, veil: to.veil })
      opacity.set(0)
      run(y, to.y, m.spring('layout'))
      run(scale, to.scale, m.spring('layout'))
      run(opacity, to.opacity, m.fade)
      return
    }
    // 补位：升起或退后
    run(y, to.y, m.spring('layout'))
    run(scale, to.scale, m.spring('layout'))
    run(veil, to.veil, m.spring('layout'))
    run(opacity, to.opacity, m.fade)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot, geo.peekOffset, geo.peekScale])

  // ── 拖动（只有前牌） ──
  const [over, setOver] = useState<DeckDirection | null>(null)
  const [dragging, setDragging] = useState(false)
  useMotionValueEvent(x, 'change', (v) => {
    if (!dragging) return
    const next = v > geo.threshold ? 'right' : v < -geo.threshold ? 'left' : null
    setOver((cur) => (cur === next ? cur : next))
  })
  // 边缘着色和标签只跟手：撤销回来、从顶上落下这类非拖动位移不显示
  const engaged = useMotionValue(0)
  const rightTint = useTransform(() => engaged.get() * clamp01(x.get() / geo.threshold))
  const leftTint = useTransform(() => engaged.get() * clamp01(-x.get() / geo.threshold))

  const armed = state.armed?.key === entry.key
  const card = entry.card
  const primary = orderedOptions(card)[0]!
  const laterOption: DecisionOption = card.options.find((o) => o.id === 'later') ?? {
    id: 'later',
    label: '放一边'
  }
  const rightLabel = card.stale
    ? primary.label
    : card.outbound
      ? armed
        ? '确认发送'
        : `${primary.label} · 先待确认`
      : primary.label
  const rightNote = card.stale
    ? '松手后助手重新看一遍'
    : card.outbound
      ? armed
        ? '松手即排队，5 秒内可撤销'
        : '对外动作，松手只进入待确认'
      : '松手即作答，Z 可撤销'

  const onPointerDown = (e: React.PointerEvent): void => {
    if (!front) return
    const target = e.target as HTMLElement
    if (target.closest('button, a, input, textarea, [data-no-drag]')) return
    // 拖牌面不选字：选中的文字再按下去会变成浏览器原生拖放，指针被取消，下一次就拖不动了
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
    // 焦点还在输入框里时拿回来，松手后键盘照样能用
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement.closest('[data-entry]')
    ) {
      document.activeElement.blur()
      onGrab()
    }
    registry.settle()
    dragControls.start(e)
  }

  const springBack = (velocity: number): void => {
    if (m.reduced) x.set(0)
    else registry.track(animate(x, 0, m.spring('panel', { velocity })))
  }

  const onDragEnd = (_: unknown, info: { velocity: { x: number } }): void => {
    setDragging(false)
    setOver(null)
    const off = x.get()
    const v = info.velocity.x
    const flung =
      Math.abs(off) > geo.threshold * 0.5 && Math.abs(v) > 700 && Math.sign(v) === Math.sign(off)
    if (Math.abs(off) <= geo.threshold && !flung) {
      springBack(v)
      return
    }
    const drag: DragRelease = { x: off, rotate: tiltOf(off, geo), velocity: v }
    if (off > 0) store.primary({ via: 'drag', drag })
    else store.setAside({ via: 'drag', drag })
    // 卡还在前牌（对外动作进入待确认、过期卡开始重新判断）：回到原位
    if (store.getState().queue[0]?.key === entry.key) springBack(v)
  }

  const face = faceProps({
    entry,
    state,
    density,
    height: geo.height,
    interactive: front,
    pressed: front ? pressed : null,
    washKey
  })

  return (
    <motion.div
      className={cn('absolute inset-x-0 top-0', front && 'touch-none')}
      style={{
        x,
        y,
        scale,
        rotate,
        opacity,
        zIndex: 30 - slot,
        transformOrigin: '50% 100%',
        height: geo.height,
        pointerEvents: slot <= 2 ? undefined : 'none'
      }}
      data-slot={slot}
      data-entry={entry.key}
      aria-hidden={front ? undefined : true}
      drag={front ? 'x' : false}
      dragControls={dragControls}
      dragListener={false}
      dragMomentum={false}
      onPointerDown={onPointerDown}
      onDragStart={() => {
        engaged.set(1)
        setDragging(true)
      }}
      onDragEnd={onDragEnd}
    >
      <div
        className={cn(
          'relative h-full',
          front && 'cursor-grab active:cursor-grabbing',
          dragging && 'select-none'
        )}
      >
        <DecisionCardView
          {...face}
          className="h-full shadow-[0_1px_2px_rgb(0_0_0/0.10),0_10px_28px_-14px_rgb(0_0_0/0.55)]"
          onOption={(id) => {
            store.choose(id, { via: 'click' })
            onAfterClick()
          }}
          onFocusInput={() => {
            const ed = store.getState().editing
            if (!ed || ed.key !== entry.key || ed.mode === 'draft') store.setEditing('note')
          }}
          onSubmitNote={(text) => {
            store.submitNote(text)
            onAfterClick()
          }}
          onCancelEdit={() => {
            store.escape()
            onAfterClick()
          }}
          onDraftChange={(id, body) => store.setDraftBody(entry.key, id, body)}
          onTogglePick={(i) => store.togglePick(entry.key, i)}
        />

        <PeekVeil veil={veil} />

        {front ? (
          <>
            {/* 拖动中：边缘着色，写出松手后要做的事 */}
            <motion.div
              aria-hidden
              className="dk-tint-right pointer-events-none absolute inset-0 rounded-[var(--r-card)]"
              style={{ opacity: rightTint }}
            />
            <motion.div
              aria-hidden
              className="dk-tint-left pointer-events-none absolute inset-0 rounded-[var(--r-card)]"
              style={{ opacity: leftTint }}
            />
            <DragLabel
              side="right"
              active={over === 'right'}
              opacity={rightTint}
              title={rightLabel}
              note={rightNote}
            />
            <DragLabel
              side="left"
              active={over === 'left'}
              opacity={leftTint}
              title={laterOption.label}
              note={laterOption.hint ? `松手后${laterOption.hint}` : '松手即放一边，Z 可撤销'}
            />
          </>
        ) : null}
      </div>
    </motion.div>
  )
}

/**
 * 后面的牌的两层遮罩，都只改 opacity：
 * - 底边：露出来的那一条只是牌的边，不露出底部那排按钮和输入框（补位途中也不会透出来）；
 * - 压暗：升起时这层淡掉，读起来像「走到光里」。
 */
function PeekVeil({ veil }: { veil: MotionValue<number> }): React.JSX.Element {
  const edge = useTransform(veil, [0, 0.2], [0, 1])
  return (
    <>
      <motion.div
        aria-hidden
        className="pointer-events-none absolute inset-x-px bottom-px h-[52px] rounded-b-[calc(var(--r-card)-1px)] bg-ink-3 dark:bg-ink-2"
        style={{ opacity: edge }}
      />
      <motion.div
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-[var(--r-card)] bg-ink-0"
        style={{ opacity: veil }}
      />
    </>
  )
}

function DragLabel({
  side,
  active,
  opacity,
  title,
  note
}: {
  side: DeckDirection
  active: boolean
  opacity: MotionValue<number>
  title: string
  note: string
}): React.JSX.Element {
  const m = useLabMotion()
  // 标签和提示是一组：同一块不透明的底，贴在牌面顶边的角上（向右拖在左上角，向左拖在右上角），
  // 向上探出牌面约四成，所以只压到顶部那行类型标签的一小块，不压标题和正文。
  // 牌堆容器要给这一截留出上方空间（不要在牌堆外面套 overflow-y 裁切）
  return (
    <div
      aria-hidden
      data-drag-label-anchor={side}
      className={cn(
        'pointer-events-none absolute top-0 z-30 -translate-y-[40%]',
        side === 'right' ? 'left-3' : 'right-3'
      )}
    >
      <motion.div
        className={cn(
          'flex max-w-[260px] flex-col gap-1 rounded-[10px] bg-ink-3 p-1.5 pb-1 shadow-[0_6px_18px_-8px_rgb(0_0_0/0.45),inset_0_0_0_1px_rgb(var(--ink-border)/0.7)] dark:bg-ink-2',
          side === 'right' ? 'items-start' : 'items-end'
        )}
        style={{ opacity }}
        data-drag-label={side}
      >
        <motion.span
          initial={false}
          animate={{ scale: active && !m.reduced ? 1.06 : 1 }}
          transition={m.reduced ? m.instant : m.spring('swap')}
          className={cn(
            'rounded-full px-2.5 text-meta font-semibold leading-5',
            side === 'right'
              ? active
                ? 'dk-cta'
                : 'bg-ink-3 text-coral shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.6)] dark:bg-ink-2'
              : active
                ? 'bg-ink-fg-2 text-ink-0'
                : 'bg-ink-3 text-ink-fg-1 shadow-[inset_0_0_0_1px_rgb(var(--ink-fg-2)/0.5)] dark:bg-ink-2'
          )}
        >
          {title}
        </motion.span>
        <span className="px-1 text-micro leading-4 text-ink-fg-2">
          {active ? note : '再拖远一点'}
        </span>
      </motion.div>
    </div>
  )
}

// ── 飞出去的牌（抛出、退到最后、撤下） ────────────────────────────────────

interface Ghost {
  id: string
  kind: 'throw' | 'back' | 'withdraw'
  dir: DeckDirection
  face: Snapshot
  drag?: DragRelease
  /** 键盘或自动作答：按下的选项 */
  pressed?: string | null
}

function GhostCard({
  ghost,
  geo,
  registry,
  onDone
}: {
  ghost: Ghost
  geo: Geometry
  registry: Registry
  onDone(id: string): void
}): React.JSX.Element {
  const m = useLabMotion()
  const x = useMotionValue(ghost.drag?.x ?? 0)
  const y = useMotionValue(0)
  const scale = useMotionValue(1)
  const opacity = useMotionValue(1)
  const veil = useMotionValue(0)
  const rotate = useTransform(x, (v) => tiltOf(v, geo))

  useLayoutEffect(() => {
    const list: AnimationPlaybackControls[] = []
    const run = (mv: MotionValue<number>, v: number, t: Transition): void => {
      list.push(registry.track(animate(mv, v, t)))
    }
    if (m.reduced) {
      // 减少动效：原地 120 ms 淡出（拖过的牌从松手的位置淡出）
      run(opacity, 0, m.fade)
    } else if (ghost.kind === 'throw') {
      const dir = ghost.dir === 'right' ? 1 : -1
      const target = dir * geo.width * geo.travel
      const from = x.get()
      const distance = Math.abs(target - from)
      // 往回甩的速度不算数
      const v =
        ghost.drag && Math.sign(ghost.drag.velocity) === dir
          ? Math.abs(ghost.drag.velocity)
          : undefined
      const raw = m.throwMs(distance, v)
      run(x, target, m.tween(raw, { ease: 'out' }))
      run(opacity, 0, m.tween(raw * 0.6, { ease: 'standard', delay: raw * 0.4 }))
    } else if (ghost.kind === 'back') {
      const to = poseOf(2, geo)
      run(y, to.y + geo.peekOffset, m.spring('layout'))
      run(scale, to.scale - geo.peekScale, m.spring('layout'))
      run(veil, to.veil, m.spring('layout'))
      run(opacity, 0, m.fade)
    } else {
      // 撤下：轻轻收起并淡出，不是用户作答，所以不朝任何方向飞
      const raw = m.tokens.throw.key
      run(y, -8, m.tween(raw, { ease: 'out' }))
      run(scale, 0.97, m.tween(raw, { ease: 'out' }))
      run(opacity, 0, m.tween(raw, { ease: 'out' }))
    }
    let alive = true
    void Promise.all(list.map((c) => c.finished)).then(
      () => alive && onDone(ghost.id),
      () => alive && onDone(ghost.id)
    )
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <motion.div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0"
      style={{
        x,
        y,
        scale,
        rotate,
        opacity,
        zIndex: ghost.kind === 'back' ? 1 : 50,
        transformOrigin: '50% 100%',
        height: geo.height
      }}
      data-ghost={ghost.kind}
    >
      <div className="relative h-full">
        <DecisionCardView
          {...ghost.face}
          interactive={false}
          pressed={ghost.pressed ?? null}
          className="h-full shadow-[0_1px_2px_rgb(0_0_0/0.10),0_16px_36px_-14px_rgb(0_0_0/0.6)]"
        />
        <PeekVeil veil={veil} />
        {ghost.kind === 'throw' && ghost.drag ? (
          <div
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-0 rounded-[var(--r-card)]',
              ghost.dir === 'right' ? 'dk-tint-right' : 'dk-tint-left'
            )}
          />
        ) : null}
      </div>
    </motion.div>
  )
}

// ── 顶部：助手标记和「N 件事需要我」 ──────────────────────────────────────

export interface DeckHeaderProps {
  store: DeckStore
  density?: CardDensity
  /** 是否显示右侧的一句状态（最近一次操作的结果） */
  showNotice?: boolean
  className?: string
}

/** 「5 件事需要我」→ 作答后「已处理 3 · 还剩 2」→ 全部答完「没有事情在等」 */
export function deckHeadline(state: DeckState): string {
  const n = state.queue.length
  if (n === 0) return '没有事情在等'
  if (state.handled === 0) return `${n} 件事需要我`
  return `已处理 ${state.handled} · 还剩 ${n}`
}

export function DeckHeader({
  store,
  density = 'full',
  showNotice = true,
  className
}: DeckHeaderProps): React.JSX.Element {
  const m = useLabMotion()
  const state = useDeckState(store)
  const n = state.queue.length
  const notice = state.notice
  return (
    <div className={cn('flex h-8 items-center gap-3', className)} data-deck-header="">
      <AssistantMark
        state={n > 0 ? 'waiting' : 'resting'}
        size={22}
        count={n}
        label={deckHeadline(state)}
        className="shrink-0"
      />
      {showNotice && density === 'full' ? (
        <div className="relative ml-auto grid min-w-0 flex-1 justify-items-end overflow-hidden text-micro">
          <AnimatePresence mode="popLayout" initial={false}>
            {notice ? (
              <motion.span
                key={notice.id}
                data-deck-notice=""
                className={cn(
                  'max-w-full truncate',
                  notice.tone === 'warn'
                    ? 'text-coral'
                    : notice.tone === 'ok'
                      ? 'text-ink-fg-1'
                      : 'text-ink-fg-2'
                )}
                initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
                transition={m.reduced ? m.fade : m.spring('swap')}
              >
                {notice.text}
              </motion.span>
            ) : null}
          </AnimatePresence>
        </div>
      ) : null}
    </div>
  )
}

// ── 牌堆 ──────────────────────────────────────────────────────────────────

export interface DecisionDeckProps {
  store: DeckStore
  /** 'full'：「今天」页一栏；'compact'：托盘弹窗、迷你窗 */
  density?: CardDensity
  /** 覆盖牌宽（px）。缺省：full 取旋钮「牌宽」，compact 为 344（368 宽的弹窗去掉内边距） */
  width?: number
  /** 覆盖牌高（px）。缺省取旋钮「牌高」或「紧凑牌高」 */
  height?: number
  /** 是否在舞台上监听 J / K / 数字 / Enter / E / S / Z / Esc。同屏有多副牌时只给一副开 */
  keyboard?: boolean
  /** 显示顶部的助手标记和计数 */
  header?: boolean
  /** 显示牌堆下方的撤销条 */
  undoTray?: boolean
  /** 显示牌堆下方「后面还有 N 张」和按键提示 */
  footer?: boolean
  className?: string
}

export function DecisionDeck({
  store,
  density = 'full',
  width,
  height,
  keyboard = true,
  header = true,
  undoTray = true,
  footer = true,
  className
}: DecisionDeckProps): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const state = useDeckState(store)
  const focusStage = useFocusStage()
  const registry = useRegistry()
  const hints = useRef(new Map<string, EnterHint>()).current
  const [ghosts, setGhosts] = useState<Ghost[]>([])
  const [washes, setWashes] = useState<Record<string, number>>({})
  const [pulse, setPulse] = useState<{ key: string; optionId: string; n: number } | null>(null)
  const pulseSerial = useRef(0)
  const ghostSerial = useRef(0)
  const compact = density === 'compact'
  const rootRef = useRef<HTMLDivElement | null>(null)

  const geo: Geometry = useMemo(
    () => ({
      width: width ?? (compact ? 344 : k.cardWidth),
      height: height ?? (compact ? k.compactHeight : k.cardHeight),
      peekOffset: compact ? Math.round(k.peekOffset * 0.8) : k.peekOffset,
      peekScale: k.peekScale,
      threshold: compact ? Math.round(k.dragThreshold * 0.75) : k.dragThreshold,
      tilt: k.dragTilt,
      travel: k.throwTravel
    }),
    [width, height, compact, k]
  )

  // 第一次挂载：按发牌的节奏进场（deal 令牌）。提示必须在子组件的 layout effect 之前写好，所以放在渲染里
  const dealt = useRef(false)
  if (!dealt.current) {
    dealt.current = true
    state.queue.forEach((entry, index) => hints.set(entry.key, { kind: 'deal', index }))
  }

  // 状态的最新值：事件回调里拍快照用
  const stateRef = useRef(state)
  stateRef.current = state

  const addGhost = (g: Omit<Ghost, 'id'>): void => {
    const id = `g${++ghostSerial.current}`
    setGhosts((list) => [...list, { ...g, id }])
  }
  const snapshot = (entry: DeckEntry, armedOverride?: boolean): Snapshot => {
    const face = faceProps({
      entry,
      state: stateRef.current,
      density,
      height: geo.height,
      interactive: false,
      pressed: null
    })
    return armedOverride === undefined ? face : { ...face, armed: armedOverride }
  }

  const pressPulse = (key: string, optionId: string): void => {
    const n = ++pulseSerial.current
    setPulse({ key, optionId, n })
    window.setTimeout(
      () => setPulse((p) => (p?.n === n ? null : p)),
      m.ms(Math.max(90, m.tokens.arm.duration))
    )
  }

  useDeckEvents(store, (e) => {
    switch (e.type) {
      case 'answer':
      case 'queue': {
        registry.settle()
        addGhost({
          kind: 'throw',
          dir: e.direction,
          // 对外动作确认时，牌面上主按钮是「确认发送」
          face: snapshot(e.entry, e.type === 'queue' ? true : undefined),
          drag: e.drag,
          pressed: e.via === 'drag' ? null : e.option.id === 'note' ? null : e.option.id
        })
        return
      }
      case 'cycle': {
        registry.settle()
        if (e.dir === 1 && stateRef.current.queue.length > 3) {
          addGhost({ kind: 'back', dir: 'right', face: snapshot(e.from) })
        }
        if (e.dir === -1) hints.set(e.to.key, { kind: 'from-top' })
        return
      }
      case 'undo':
        registry.settle()
        hints.set(e.entry.key, { kind: 'return', dir: e.item.direction })
        return
      case 'arrive':
        if (e.at === 'front') {
          registry.settle()
          hints.set(e.entry.key, { kind: 'from-top' })
        }
        return
      case 'rejudged':
        if (e.outcome.kind === 'update') {
          const key = e.entry.key
          setWashes((w) => ({ ...w, [key]: (w[key] ?? 0) + 1 }))
        }
        if (e.outcome.kind === 'withdraw' && e.wasFront) {
          registry.settle()
          addGhost({
            kind: 'withdraw',
            dir: 'right',
            face: { ...snapshot(e.entry), rejudging: false }
          })
        }
        return
      case 'edit': {
        // 已在编辑时再按 E（或点「改一下」）：把焦点放回输入框，不另起状态
        const root = rootRef.current
        window.requestAnimationFrame(() => {
          const slot = root?.querySelector('[data-slot="0"]')
          const field = slot?.querySelector<HTMLElement>(e.mode === 'draft' ? 'textarea' : 'input')
          if (field && document.activeElement !== field) field.focus({ preventScroll: true })
        })
        return
      }
      case 'arm':
      case 'press':
        if (e.via !== 'click' && e.via !== 'drag') pressPulse(e.entry.key, e.option.id)
        return
      case 'reset':
        registry.settle()
        setGhosts([])
        setWashes({})
        e.queue.forEach((entry, index) => hints.set(entry.key, { kind: 'deal', index }))
        return
      default:
        return
    }
  })

  useStageKeydown((e) => {
    if (!keyboard) return
    // 动画中按键：handleDeckKey 触发的事件会先 settle() 再开始新动作
    if (handleDeckKey(store, e)) e.preventDefault()
  })

  const removeGhost = useCallback((id: string) => {
    setGhosts((list) => list.filter((g) => g.id !== id))
  }, [])

  const visible = state.queue.slice(0, 3)
  const more = Math.max(0, state.queue.length - 3)
  const empty = state.queue.length === 0
  const stackHeight = geo.height + 2 * geo.peekOffset
  const showEmpty = empty && ghosts.every((g) => g.kind !== 'throw' && g.kind !== 'withdraw')

  return (
    <div
      ref={rootRef}
      className={cn('flex flex-col', className)}
      style={{ width: geo.width }}
      data-deck=""
    >
      {header ? <DeckHeader store={store} density={density} className="mb-2.5" /> : null}

      <div
        className="relative"
        style={{ height: empty ? (showEmpty ? undefined : stackHeight) : stackHeight }}
        data-deck-stack=""
      >
        {visible
          .map((entry, slot) => (
            <StackCard
              key={entry.key}
              entry={entry}
              slot={slot}
              state={state}
              store={store}
              geo={geo}
              density={density}
              registry={registry}
              hints={hints}
              pressed={pulse && pulse.key === entry.key ? pulse.optionId : null}
              washKey={washes[entry.key]}
              onGrab={focusStage}
              onAfterClick={() => {
                // 点完按钮把焦点还给舞台，继续收键盘；进入编辑时焦点留在输入框
                if (!store.getState().editing) focusStage()
              }}
            />
          ))
          .reverse()}
        {ghosts.map((g) => (
          <GhostCard key={g.id} ghost={g} geo={geo} registry={registry} onDone={removeGhost} />
        ))}
        <AnimatePresence>
          {showEmpty ? <EmptyState key="empty" handled={state.handled} compact={compact} /> : null}
        </AnimatePresence>
      </div>

      {footer && !empty ? (
        <div
          className={cn(
            'flex h-6 items-center text-micro text-ink-fg-3',
            compact ? 'mt-1' : 'mt-1.5'
          )}
        >
          {!compact ? (
            <span>
              <kbd className="font-mono text-ink-fg-2">J</kbd>{' '}
              <kbd className="font-mono text-ink-fg-2">K</kbd> 切换 · 拖动牌面：向右
              {state.queue[0]?.card.outbound ? '进入待确认' : '作答'}，向左放一边
            </span>
          ) : null}
          <span className="ml-auto tabular-nums">{more > 0 ? <MoreCount n={more} /> : null}</span>
        </div>
      ) : null}

      {undoTray ? (
        <motion.div layout={m.reduced ? false : 'position'} transition={m.spring('layout')}>
          <UndoTray
            store={store}
            density={density}
            className={state.pending.length ? 'mt-2' : undefined}
          />
        </motion.div>
      ) : null}
    </div>
  )
}

function MoreCount({ n }: { n: number }): React.JSX.Element {
  const m = useLabMotion()
  return (
    <span className="inline-flex items-center gap-1" data-deck-more={n}>
      后面还有
      <span className="relative inline-grid overflow-hidden">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={n}
            className="font-medium text-ink-fg-1"
            initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={m.reduced ? m.fade : m.spring('swap')}
          >
            {n}
          </motion.span>
        </AnimatePresence>
      </span>
      张
    </span>
  )
}

function EmptyState({
  handled,
  compact
}: {
  handled: number
  compact: boolean
}): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.div
      className={cn(
        'flex items-center gap-3 rounded-[var(--r-card)] border border-dashed border-ink-border/60',
        compact ? 'px-3 py-4' : 'px-5 py-6'
      )}
      initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: m.fade }}
      transition={m.reduced ? m.fade : m.spring('panel')}
      data-deck-empty=""
    >
      <AssistantMark state="resting" size={32} />
      <div>
        <p className="text-aux font-medium text-ink-fg">没有事情在等</p>
        <p className="mt-0.5 text-meta text-ink-fg-3">
          {handled > 0 ? `今天已处理 ${handled} 件，` : ''}新的决策卡会出现在这里
        </p>
      </div>
    </motion.div>
  )
}
