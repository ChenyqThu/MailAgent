// 「需要我」牌堆。只负责界面：订阅状态机的状态和事件，把事件翻译成动画。
// 真人的键盘、点击、拖动和外部脚本都调状态机的同一组方法，所以界面上看到的完全一致；
// 界面不调用任何作答出口（store.actions 只用来给选择器判断显示什么）。
//
// 动画分工：
//   - 抛出（throw）：motion 的 animate()，拖动松手时继承速度，键盘固定时长，EASE_OUT；
//     飞行途中淡出，所以不会在舞台边缘被硬切。
//   - 补位（layout）：后面的牌升到前牌位置，layout 弹簧；撤销回来用 panel 弹簧。
//   - 按下（press）、计数跳动（swap）、待确认（arm）：在牌面组件里。
// 动画期间再按键：settle() 先把所有在跑的动画直接跳到终态，再开始新动作，不排队、不吞键。
// 补位保护：一张牌换到前牌后的 armSettleMs 内，鼠标点它的作答按钮不算（正要点的按钮可能已经换成这张的），
// 键盘不受影响。牌堆第一次发牌时的前牌不在此列。
// 减少动效：抛出和升起换成 120 ms 淡出淡入；拖动照常可用，松手后淡出代替抛出。
//
// 键盘：J / K 切换，数字键选项，Enter 推荐项，E 改一下，S 放一边，Z 撤销，Esc 退出待确认。
// 经 keymap.ts 的 decisions 作用域注册，同屏只有认领了键盘的那一副响应，焦点要在 keyboardRoot 里；
// 按住不放的自动重复一律忽略。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import { useTranslation } from 'react-i18next'

import { AssistantMark, SwapLine, type SwapTone, useSharedMotion } from '@shared/agent-activity'
import { Kbd } from '@shared/components/ui/Kbd'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { isEditableTarget } from '@shared/hooks/useShortcut'
import { matchesKeymap, useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { DECK_TIMING_DEFAULTS } from '@shared/lib/motion-tokens'

import { DecisionCardView, type DecisionCardViewProps } from './DecisionCardView'
import {
  type DeckGeometry,
  VISIBLE_CARDS,
  clamp01,
  poseOf,
  resolveGeometry,
  throwMs,
  tiltOf
} from './deckGeometry'
import { type TextCtx, deckHeadline, noticeText, optionLabel, useTextCtx } from './deckText'
import { useDeckKeyboardClaim } from './keyboardClaim'
import { answerUndoNotice, draftsOf, picksOf, primaryOption } from './selectors'
import { DECK_EXIT_IDS, LATER_EXIT } from './store'
import type {
  DecisionDeckProps,
  DecisionDeckStore,
  DeckDirection,
  DeckEntry,
  DeckNotice,
  DeckState,
  DecisionOptionRole,
  DragRelease
} from './types'
import { UndoTray } from './UndoBar'
import { useDeckEvents, useDeckState } from './useDeckStore'

// ── 键盘 ──────────────────────────────────────────────────────────────────

/** 向右拖相当于主选项，页脚提示按它的作用写 */
function footerActionKey(role: DecisionOptionRole): string {
  switch (role) {
    case 'outbound':
      return 'decisions.deck.footer.actionArm'
    case 'rejudge':
      return 'decisions.deck.footer.actionRejudge'
    case 'open':
      return 'decisions.deck.footer.actionOpen'
    case 'retry':
      return 'decisions.deck.footer.actionRetry'
    default:
      return 'decisions.deck.footer.actionAnswer'
  }
}

/** 按住不放的自动重复不算：消费掉，不往下传 */
function swallowRepeat(evt: KeyboardEvent): boolean {
  if (!evt.repeat) return false
  evt.preventDefault()
  return true
}

/** 牌堆处理了这个键：拦下浏览器的默认输入，否则 E、数字键让输入框拿到焦点后字符会跟着进去 */
function handled(evt: KeyboardEvent): true {
  evt.preventDefault()
  return true
}

function isEmptyDeck(store: DecisionDeckStore): boolean {
  return store.getState().queue.length === 0
}

function useDeckKeys(
  store: DecisionDeckStore,
  enabled: boolean,
  root: React.RefObject<HTMLElement | null>
): void {
  const opts = { enabled, root }
  // 牌堆里没有卡时，J、K、数字、Enter、E、S 让给页面（「今天」页的列表键）：不拦默认动作，
  // 返回未处理。Z 和 Esc 不在此列：空牌堆上仍能撤回刚才的放一边或作答
  const onNext = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (isEmptyDeck(store)) return false
      if (!swallowRepeat(evt)) store.next({ via: 'key' })
      return handled(evt)
    },
    [store]
  )
  const onPrev = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (isEmptyDeck(store)) return false
      if (!swallowRepeat(evt)) store.prev({ via: 'key' })
      return handled(evt)
    },
    [store]
  )
  const onPick = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (isEmptyDeck(store)) return false
      if (!swallowRepeat(evt)) store.pickIndex(Number(evt.key), { via: 'key' })
      return handled(evt)
    },
    [store]
  )
  const onPrimary = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (isEmptyDeck(store)) return false
      if (swallowRepeat(evt)) return true
      // 焦点在按钮上时 Enter 就是点这个按钮，走和鼠标相同的路径，不再另外触发一次
      if (evt.target instanceof Element && evt.target.closest('button, a')) return false
      store.primary({ via: 'key' })
      return handled(evt)
    },
    [store]
  )
  const onEdit = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (isEmptyDeck(store)) return false
      if (!swallowRepeat(evt)) store.edit()
      return handled(evt)
    },
    [store]
  )
  const onAside = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (isEmptyDeck(store)) return false
      if (!swallowRepeat(evt)) store.setAside({ via: 'key' })
      return handled(evt)
    },
    [store]
  )
  const onUndo = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (!swallowRepeat(evt)) store.undo({ via: 'key' })
      return handled(evt)
    },
    [store]
  )
  const onEscape = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (!swallowRepeat(evt)) store.escape()
      return handled(evt)
    },
    [store]
  )
  useKeymapShortcut('decisionsNext', onNext, opts)
  useKeymapShortcut('decisionsPrev', onPrev, opts)
  useKeymapShortcut('decisionsPick', onPick, opts)
  useKeymapShortcut('decisionsPrimary', onPrimary, opts)
  useKeymapShortcut('decisionsEdit', onEdit, opts)
  useKeymapShortcut('decisionsAside', onAside, opts)
  useKeymapShortcut('decisionsUndo', onUndo, opts)
  useKeymapShortcut('decisionsEscape', onEscape, opts)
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

interface Hints {
  set(key: string, hint: EnterHint): void
  take(key: string): EnterHint | undefined
}

function createHints(initial: readonly DeckEntry[]): Hints {
  const map = new Map<string, EnterHint>()
  initial.forEach((entry, index) => map.set(entry.key, { kind: 'deal', index }))
  return {
    set: (key, hint) => void map.set(key, hint),
    take(key) {
      const hint = map.get(key)
      map.delete(key)
      return hint
    }
  }
}

// ── 一张在牌堆里的牌 ──────────────────────────────────────────────────────

interface FaceProps {
  entry: DeckEntry
  state: DeckState
  store: DecisionDeckStore
  density: 'full' | 'compact'
  height: number
  interactive: boolean
  showKeys: boolean
  now: number
  pressed: string | null
  washKey?: number
}

/** 从状态里取出一张牌当前该怎么画（飞出去的牌也用它拍一张快照） */
function faceProps({
  entry,
  state,
  store,
  density,
  height,
  interactive,
  showKeys,
  now,
  pressed,
  washKey
}: FaceProps): DecisionCardViewProps {
  const drafts = draftsOf(state, entry)
  return {
    card: entry.card,
    actions: store.actions,
    density,
    height,
    interactive,
    showKeys,
    now,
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

type Snapshot = DecisionCardViewProps

/** 松手后的弹簧：继承拖动速度。速度按慢放倍数换算 */
function springWithVelocity(m: ReturnType<typeof useSharedMotion>, velocity: number): Transition {
  return { ...m.spring('panel'), velocity: velocity * m.speed } as Transition
}

interface StackCardProps {
  entry: DeckEntry
  slot: number
  state: DeckState
  store: DecisionDeckStore
  geo: DeckGeometry
  density: 'full' | 'compact'
  registry: Registry
  hints: Hints
  pressed: string | null
  showKeys: boolean
  now: number
  washKey?: number
  onAfterClick(): void
  /** 按下牌面开始拖动时把焦点还给牌堆 */
  onGrab(): void
  onOpenLink?: DecisionDeckProps['onOpenLink']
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
  showKeys,
  now,
  washKey,
  onAfterClick,
  onGrab,
  onOpenLink
}: StackCardProps): React.JSX.Element {
  const m = useSharedMotion()
  const ctx = useTextCtx()
  const { t } = useTranslation()
  const front = slot === 0
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const scale = useMotionValue(1)
  const opacity = useMotionValue(0)
  const veil = useMotionValue(0)
  const rotate = useTransform(x, (v) => tiltOf(v, geo))
  const dragControls = useDragControls()
  const prevSlot = useRef<number | null>(null)
  /** 补位保护的起点：这张牌换到前牌的时刻（Date.now）；第一次发牌和不在前牌时为 null */
  const frontSince = useRef<number | null>(null)
  const { peekOffset, peekScale, width } = geo

  // 进场与补位
  useLayoutEffect(() => {
    const g = { peekOffset, peekScale }
    const to = poseOf(slot, g)
    const hint = hints.take(entry.key)
    const run = (mv: MotionValue<number>, v: number, tr: Transition): void => {
      registry.track(animate(mv, v, tr))
    }
    const settleTo = (p: ReturnType<typeof poseOf>): void => {
      y.set(p.y)
      scale.set(p.scale)
      veil.set(p.veil)
    }
    // 动画的起点：用 jump 瞬移过去，不把这一下算成速度带进后面的弹簧
    const startFrom = (p: ReturnType<typeof poseOf>): void => {
      y.jump(p.y, false)
      scale.jump(p.scale, false)
      veil.jump(p.veil, false)
    }
    const mounting = prevSlot.current === null
    const changed = prevSlot.current !== slot
    prevSlot.current = slot
    if (slot !== 0) frontSince.current = null
    else if ((changed && !mounting) || hint?.kind === 'return' || hint?.kind === 'from-top') {
      frontSince.current = Date.now()
    }
    if (!mounting && !changed && !hint) {
      // 只有几何或动效环境变了（调参）：直接到位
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
      run(y, to.y, m.deal(hint.index))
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
      x.jump(dir * width * 0.55, false)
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
  }, [
    slot,
    peekOffset,
    peekScale,
    width,
    entry.key,
    hints,
    registry,
    m,
    x,
    y,
    scale,
    veil,
    opacity
  ])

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
  const primary = primaryOption(card, store.actions)
  const laterOption = card.options.find((o) => o.role === 'later') ?? LATER_EXIT
  const outbound = primary?.role === 'outbound'
  const primaryLabel = primary ? optionLabel(ctx, primary.label, primary.id) : ''
  const rightLabel = !primary
    ? ''
    : card.stale
      ? primaryLabel
      : outbound
        ? armed
          ? t('decisions.deck.confirmSend')
          : t('decisions.deck.drag.rightArm', { label: primaryLabel })
        : primaryLabel
  const undoKeyText = shortcutDisplay('decisionsUndo') ?? ''
  const rightNote = card.stale
    ? t('decisions.deck.drag.noteStale')
    : outbound
      ? armed
        ? t('decisions.deck.drag.noteQueue')
        : t('decisions.deck.drag.noteArm')
      : primary?.role === 'open'
        ? t('decisions.deck.drag.noteOpen')
        : primary?.role === 'retry'
          ? t('decisions.deck.drag.noteRetry')
          : t('decisions.deck.drag.noteAnswer', { key: undoKeyText })
  const leftNote = laterOption.hint
    ? t('decisions.deck.drag.noteLaterHint', { hint: laterOption.hint })
    : t('decisions.deck.drag.noteLater', { key: undoKeyText })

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

  // 补位保护：detail 为 0 的点击来自键盘或读屏软件，照常放行
  const onClickCapture = (e: React.MouseEvent): void => {
    const since = frontSince.current
    if (!front || since === null || e.detail === 0) return
    if (Date.now() - since >= m.ms(DECK_TIMING_DEFAULTS.armSettleMs)) return
    if (!(e.target instanceof Element) || !e.target.closest('[data-option]')) return
    e.preventDefault()
    e.stopPropagation()
  }

  const springBack = (velocity: number): void => {
    if (m.reduced) x.set(0)
    else registry.track(animate(x, 0, springWithVelocity(m, velocity)))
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
    // 向右拖相当于 Enter：没有推荐项的卡（不可作答、答题卡）只弹回
    if (off > 0 && !primary) {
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
    store,
    density,
    height: geo.height,
    interactive: front,
    showKeys: front && showKeys,
    now,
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
        pointerEvents: slot < VISIBLE_CARDS ? undefined : 'none'
      }}
      data-slot={slot}
      data-entry={entry.key}
      aria-hidden={front ? undefined : true}
      drag={front ? 'x' : false}
      dragControls={dragControls}
      dragListener={false}
      dragMomentum={false}
      onPointerDown={onPointerDown}
      onClickCapture={onClickCapture}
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
          onAside={() => {
            store.setAside({ via: 'click' })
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
          onOpenLink={onOpenLink}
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
            {primary ? (
              <DragLabel
                side="right"
                active={over === 'right'}
                opacity={rightTint}
                title={rightLabel}
                note={rightNote}
              />
            ) : null}
            <DragLabel
              side="left"
              active={over === 'left'}
              opacity={leftTint}
              title={optionLabel(ctx, laterOption.label, laterOption.id)}
              note={leftNote}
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
  const m = useSharedMotion()
  const { t } = useTranslation()
  const meta = useCjkMonoSwap('text-meta')
  const micro = useCjkMonoSwap('text-micro')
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
            'rounded-full px-2.5 font-semibold leading-5',
            meta,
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
        <span data-drag-note={note} className={cn('px-1 leading-4 text-ink-fg-2', micro)}>
          {active ? note : t('decisions.deck.drag.farther')}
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
  geo: DeckGeometry
  registry: Registry
  onDone(id: string): void
}): React.JSX.Element {
  const m = useSharedMotion()
  const x = useMotionValue(ghost.drag?.x ?? 0)
  const y = useMotionValue(0)
  const scale = useMotionValue(1)
  const opacity = useMotionValue(1)
  const veil = useMotionValue(0)
  const rotate = useTransform(x, (v) => tiltOf(v, geo))
  // 飞行开始后环境、几何再变也不重启动画：挂载时取一次
  const latest = useRef({ m, geo, ghost, registry, onDone })
  useLayoutEffect(() => {
    latest.current = { m, geo, ghost, registry, onDone }
  })

  useLayoutEffect(() => {
    const { m: env, geo: g, ghost: gh, registry: reg, onDone: done } = latest.current
    const list: AnimationPlaybackControls[] = []
    const run = (mv: MotionValue<number>, v: number, tr: Transition): void => {
      list.push(reg.track(animate(mv, v, tr)))
    }
    if (env.reduced) {
      // 减少动效：原地 120 ms 淡出（拖过的牌从松手的位置淡出）
      run(opacity, 0, env.fade)
    } else if (gh.kind === 'throw') {
      const dir = gh.dir === 'right' ? 1 : -1
      const target = dir * g.width * g.travel
      const distance = Math.abs(target - x.get())
      // 往回甩的速度不算数
      const v =
        gh.drag && Math.sign(gh.drag.velocity) === dir ? Math.abs(gh.drag.velocity) : undefined
      const raw = throwMs(env.tokens.throw, distance, v)
      run(x, target, env.tween(raw, { ease: 'out' }))
      run(opacity, 0, env.tween(raw * 0.6, { ease: 'standard', delay: raw * 0.4 }))
    } else if (gh.kind === 'back') {
      const to = poseOf(VISIBLE_CARDS - 1, g)
      run(y, to.y + g.peekOffset, env.spring('layout'))
      run(scale, to.scale - g.peekScale, env.spring('layout'))
      run(veil, to.veil, env.spring('layout'))
      run(opacity, 0, env.fade)
    } else {
      // 撤下：轻轻收起并淡出，不是用户作答，所以不朝任何方向飞
      const raw = env.tokens.throw.key
      run(y, -8, env.tween(raw, { ease: 'out' }))
      run(scale, 0.97, env.tween(raw, { ease: 'out' }))
      run(opacity, 0, env.tween(raw, { ease: 'out' }))
    }
    let alive = true
    void Promise.all(list.map((c) => c.finished)).then(
      () => alive && done(gh.id),
      () => alive && done(gh.id)
    )
    return () => {
      alive = false
    }
  }, [x, y, scale, opacity, veil])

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
          showKeys={false}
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

const NOTICE_TONE: Record<DeckNotice['tone'], SwapTone> = {
  info: 'default',
  ok: 'strong',
  warn: 'warn'
}

function DeckHeader({
  state,
  ctx,
  density,
  className
}: {
  state: DeckState
  ctx: TextCtx
  density: 'full' | 'compact'
  className?: string
}): React.JSX.Element {
  const micro = useCjkMonoSwap('text-micro')
  const n = state.queue.length
  const notice = state.notice
  return (
    <div className={cn('flex h-8 items-center gap-3', className)} data-deck-header="">
      <AssistantMark
        state={n > 0 ? 'waiting' : 'resting'}
        size={22}
        count={n}
        label={deckHeadline(ctx, state)}
        className="shrink-0"
      />
      {density === 'full' ? (
        <div
          className="relative ml-auto flex min-w-0 flex-1 justify-end overflow-hidden"
          aria-live="polite"
        >
          {notice ? (
            <span data-deck-notice={notice.code} className="min-w-0 max-w-full">
              <SwapLine
                text={noticeText(ctx, notice)}
                tone={NOTICE_TONE[notice.tone]}
                align="right"
                rise={6}
                textClassName={micro}
              />
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

// ── 牌堆 ──────────────────────────────────────────────────────────────────

export function DecisionDeck({
  store,
  density = 'full',
  width,
  height,
  keyboard = true,
  keyboardRoot,
  header = true,
  undoTray = true,
  footer = true,
  tuning,
  onOpen,
  onOpenLink,
  onRetry,
  className
}: DecisionDeckProps): React.JSX.Element {
  const m = useSharedMotion()
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const micro = useCjkMonoSwap('text-micro')
  const state = useDeckState(store)
  const registry = useRegistry()
  const [hints] = useState(() => createHints(store.getState().queue))
  const [ghosts, setGhosts] = useState<Ghost[]>([])
  const [washes, setWashes] = useState<Record<string, number>>({})
  const [pulse, setPulse] = useState<{ key: string; optionId: string; n: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const pulseSerial = useRef(0)
  const ghostSerial = useRef(0)
  const compact = density === 'compact'
  const rootRef = useRef<HTMLDivElement | null>(null)

  const claimed = useDeckKeyboardClaim(keyboard)
  useDeckKeys(store, claimed, keyboardRoot ?? rootRef)

  // 来源行的「多久以前」每半分钟刷新一次
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [])

  const geo = useMemo(
    () => resolveGeometry(density, tuning, width, height),
    [density, tuning, width, height]
  )

  // 最近一次渲染到屏幕上的状态：事件到来时状态机已经前进，飞出去的牌要按它离开之前的样子拍快照
  const renderedRef = useRef(state)
  useEffect(() => {
    renderedRef.current = state
  })

  const addGhost = (g: Omit<Ghost, 'id'>): void => {
    const id = `g${++ghostSerial.current}`
    setGhosts((list) => [...list, { ...g, id }])
  }
  const snapshot = (entry: DeckEntry, armedOverride?: boolean): Snapshot => {
    const face = faceProps({
      entry,
      state: renderedRef.current,
      store,
      density,
      height: geo.height,
      interactive: false,
      showKeys: false,
      now,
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

  const focusRoot = (): void => rootRef.current?.focus({ preventScroll: true })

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
          pressed: e.via === 'drag' || e.option.id === DECK_EXIT_IDS.note ? null : e.option.id
        })
        return
      }
      case 'cycle': {
        registry.settle()
        if (e.dir === 1 && store.getState().queue.length > VISIBLE_CARDS) {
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
      case 'press':
        // 「打开」「重试」不作答，只交给调用方；键盘和鼠标走同一条路
        if (e.option.role === 'open') onOpen?.(e.entry.card)
        else if (e.option.role === 'retry') onRetry?.()
        if (e.via !== 'click' && e.via !== 'drag') pressPulse(e.entry.key, e.option.id)
        return
      case 'arm':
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

  const removeGhost = useCallback((id: string) => {
    setGhosts((list) => list.filter((g) => g.id !== id))
  }, [])

  const visible = state.queue.slice(0, VISIBLE_CARDS)
  const more = Math.max(0, state.queue.length - VISIBLE_CARDS)
  const empty = state.queue.length === 0
  const stackHeight = geo.height + 2 * geo.peekOffset
  const showEmpty = empty && ghosts.every((g) => g.kind !== 'throw' && g.kind !== 'withdraw')
  const frontPrimary = state.queue[0] ? primaryOption(state.queue[0].card, store.actions) : null

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className={cn('flex flex-col outline-none', className)}
      style={{ width: geo.width }}
      data-deck=""
      data-keyboard={claimed ? 'claimed' : undefined}
      onKeyDownCapture={(e) => {
        // 焦点停在按钮上时按住 Enter 会反复点击；其余按键（滚动、Tab 等）的重复照常
        if (e.repeat && matchesKeymap(e, 'decisionsPrimary') && !isEditableTarget(e.target)) {
          e.preventDefault()
        }
      }}
    >
      {header ? <DeckHeader state={state} ctx={ctx} density={density} className="mb-2.5" /> : null}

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
              showKeys={claimed}
              now={now}
              washKey={washes[entry.key]}
              onGrab={focusRoot}
              onAfterClick={() => {
                // 点完按钮把焦点还给牌堆，继续收键盘；进入编辑时焦点留在输入框
                if (!store.getState().editing) focusRoot()
              }}
              onOpenLink={onOpenLink}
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
          data-deck-footer=""
          className={cn('flex h-6 items-center text-ink-fg-3', micro, compact ? 'mt-1' : 'mt-1.5')}
        >
          {!compact ? (
            <span className="inline-flex items-center gap-1">
              {claimed ? (
                <>
                  <Kbd shortcut="decisionsNext" />
                  <Kbd shortcut="decisionsPrev" />
                </>
              ) : null}
              {frontPrimary
                ? t('decisions.deck.footer.hint', {
                    action: t(footerActionKey(frontPrimary.role))
                  })
                : t('decisions.deck.footer.hintLeftOnly')}
            </span>
          ) : null}
          <span className="ml-auto tabular-nums" data-deck-more={more > 0 ? more : undefined}>
            {more > 0 ? (
              <SwapLine
                text={t('decisions.deck.footer.more', { count: more })}
                align="right"
                rise={6}
                textClassName={micro}
                className="text-ink-fg-3"
              />
            ) : null}
          </span>
        </div>
      ) : null}

      {undoTray ? (
        <motion.div layout={m.reduced ? false : 'position'} transition={m.spring('layout')}>
          <UndoTray
            store={store}
            density={density}
            className={
              state.pending.some((p) => p.outbound) ||
              (compact && answerUndoNotice(state, store.actions))
                ? 'mt-2'
                : undefined
            }
            onAnswerUndo={focusRoot}
          />
        </motion.div>
      ) : null}
    </div>
  )
}

function EmptyState({
  handled,
  compact
}: {
  handled: number
  compact: boolean
}): React.JSX.Element {
  const m = useSharedMotion()
  const { t } = useTranslation()
  const meta = useCjkMonoSwap('text-meta')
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
        <p className="text-aux font-medium text-ink-fg">{t('decisions.deck.empty.title')}</p>
        <p className={cn('mt-0.5 text-ink-fg-3', meta)}>
          {handled > 0
            ? t('decisions.deck.empty.hintHandled', { handled })
            : t('decisions.deck.empty.hint')}
        </p>
      </div>
    </motion.div>
  )
}
