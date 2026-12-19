// 场景：「今天」工作台（spec §6.4、§6.7、§8 全部）。
// 一栏 720 px，自上而下：顶部助手标记和状态句（常驻）、简报条、「需要我」牌堆、「助手正在做」
// （快速添加 + 任务行，可展开成运行面板）、今天其余的会议和截止。
//
// 牌堆、运行、简报、快速添加、截止和顶部标记共用 store.ts 里的一份状态；
// 自动演示（director.ts）调用的是和真人操作完全相同的入口。
//
// 全页规则：流光最多一处（运行面板的 useShimmerClaim）；循环中的助手标记最多一处（只有顶部的标记会转、
// 会呼吸，任务行和拆解行的标记都是静帧）；接收键盘的牌堆只有一副（由本页统一处理按键）。

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { LayoutGroup } from 'motion/react'

import { gsap } from '@shared/lib/gsap'

import {
  type SceneMeta,
  useFocusStage,
  useKnobs,
  useLabMotion,
  useReplay,
  useStageKeydown
} from '../../lab'
import { deckKnobs, handleDeckKey, UndoTray, useDeckState } from '../deck/api'
import { BriefingBar, BriefingPushDown, type BriefingAction } from '../rhythm/exports'
import { runKnobs } from '../run/api'
import { AgendaSection } from './Agenda'
import { DemoBar, PageHeader } from './Chrome'
import { type AgendaItem, todayBriefing } from './data'
import { type DemoUi, Director } from './director'
import { DoingSection } from './Doing'
import { NeedsMeSection } from './NeedsMe'
import { createTodayStore, deriveTop, type TodayStore } from './store'
import { knobs } from './tokens'
import './today.css'

export const meta: SceneMeta = {
  id: 'today',
  title: '今天 · 工作台',
  order: 10,
  summary:
    '简报条、「需要我」牌堆、「助手正在做」和今天的会议组合成一页，共用一份状态。点「演示一遍」自动走早上和多步任务两段。',
  tokens: [
    'deal',
    'throw',
    'layout',
    'swap',
    'panel',
    'press',
    'arm',
    'undo',
    'reveal',
    'shimmer',
    'morph'
  ],
  stage: { width: 720, align: 'top' }
}

type ScrollTarget = Parameters<DemoUi['scrollTo']>[0]

/**
 * 等滚动容器的内容高度先变、再连续几帧不变（收起、展开动画结束）后执行。
 * 动画在下一两帧才开始，所以一开始的「没变」不算；一直没变（本来就收着）时 250ms 后执行。
 */
function afterLayoutSettles(scroller: HTMLElement, speed: number, fn: () => void): void {
  const start = performance.now()
  const cap = 2400 / Math.max(0.05, speed)
  const first = scroller.scrollHeight
  let changed = false
  let last = first
  let still = 0
  const tick = (): void => {
    const h = scroller.scrollHeight
    if (h !== first) changed = true
    still = h === last ? still + 1 : 0
    last = h
    const elapsed = performance.now() - start
    if ((still >= 3 && (changed || elapsed > 250)) || elapsed > cap) fn()
    else requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/** 元素相对文档的布局位置（不含 transform，不含滚动） */
function layoutTop(el: HTMLElement): number {
  let y = 0
  let node: HTMLElement | null = el
  while (node) {
    y += node.offsetTop
    node = node.offsetParent as HTMLElement | null
  }
  return y
}

export default function TodayScene(): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  const rk = useKnobs(runKnobs)
  const dk = useKnobs(deckKnobs)
  const focusStage = useFocusStage()

  const [store] = useState<TodayStore>(createTodayStore)
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState)
  const deckState = useDeckState(store.deck)
  const top = deriveTop(state, deckState)

  const rootRef = useRef<HTMLDivElement | null>(null)
  const stickyRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  // ── 挂载、和实验台同步 ──
  useEffect(() => {
    store.attach()
    return () => store.detach()
  }, [store])
  useEffect(() => {
    store.setEnv({
      speed: m.speed,
      visible: m.visible,
      focusDwell: rk.focusDwell,
      minToolMs: rk.toolMin,
      splitMs: k.splitMs,
      closeDelay: k.closeDelay,
      doneHold: k.doneHold,
      resolvedLinger: k.resolvedLinger,
      leaveMs: k.leaveMs
    })
  }, [
    store,
    m.speed,
    m.visible,
    rk.focusDwell,
    rk.toolMin,
    k.splitMs,
    k.closeDelay,
    k.doneHold,
    k.resolvedLinger,
    k.leaveMs
  ])
  // 减少动效：简报正文一次全部显示，Reveal 不回报「显现完」，这里替它记上（演示和「已读」状态都靠它）
  const needsReveal = state.briefing.expanded && !state.briefing.revealed
  useEffect(() => {
    if (m.reduced && needsReveal) store.setRevealed(true)
  }, [store, m.reduced, needsReveal])

  const undoMs = m.tokens.undo.duration
  useEffect(() => {
    store.setDeckTiming({
      undoMs,
      armMs: dk.armTimeout,
      rejudgeMs: dk.rejudgeMs,
      batchGapMs: dk.batchGap,
      lingerMs: dk.settledLinger
    })
  }, [store, undoMs, dk.armTimeout, dk.rejudgeMs, dk.batchGap, dk.settledLinger])

  // ── 镜头：滚到页面的某一处（演示用，「逐张过」「去回答」也用） ──
  const mRef = useRef(m)
  mRef.current = m
  const kRef = useRef(k)
  kRef.current = k
  const scrollTo = useCallback((target: ScrollTarget): Promise<void> => {
    const root = rootRef.current
    const scroller = root?.closest<HTMLElement>('.lab-stage')
    if (!root || !scroller) return Promise.resolve()
    let y = 0
    if (target !== 'top') {
      const el =
        typeof target === 'string'
          ? root.querySelector<HTMLElement>(`[data-section="${target}"]`)
          : root.querySelector<HTMLElement>(`.tt-${target.task}`)
      if (!el) return Promise.resolve()
      const head = stickyRef.current?.offsetHeight ?? 0
      // 用布局位置（offsetTop 链）而不是 getBoundingClientRect：
      // 简报收起、列表补位这类位移动画进行中时，量到的是终点而不是半路
      const top = layoutTop(el) - layoutTop(scroller) - scroller.clientTop
      const viewTop = scroller.scrollTop + head
      const viewBottom = scroller.scrollTop + scroller.clientHeight
      // 已经在视野里（顶边在吸顶区下面，且前 420px 看得见）就不动镜头，少一个同时进行的位移
      if (top >= viewTop && top + Math.min(el.offsetHeight, 420) <= viewBottom) {
        return Promise.resolve()
      }
      y = top - head - 12
    }
    y = Math.max(0, Math.min(y, scroller.scrollHeight - scroller.clientHeight))
    const mm = mRef.current
    if (Math.abs(y - scroller.scrollTop) < 4) return Promise.resolve()
    if (mm.reduced || kRef.current.scrollMs <= 0) {
      scroller.scrollTop = y
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      gsap.to(scroller, {
        scrollTo: { y, autoKill: true },
        duration: mm.gsapSec(kRef.current.scrollMs),
        ease: mm.gsapEase.standard,
        onComplete: () => resolve(),
        onInterrupt: () => resolve()
      })
    })
  }, [])

  // 「逐张过」：收起简报，镜头到牌堆，焦点回舞台（键盘直接作答）
  const reviewDecisions = useCallback((): void => {
    store.reviewDecisions()
    focusStage()
    // 简报收起是高度动画：等页面高度停下来再量位置、决定要不要移镜头（不和收起同时动）
    const scroller = rootRef.current?.closest<HTMLElement>('.lab-stage')
    if (scroller) afterLayoutSettles(scroller, mRef.current.speed, () => void scrollTo('deck'))
  }, [store, focusStage, scrollTo])

  // 「去回答」：镜头先移到牌堆（已在视野里就不动），落定后再把那张卡调到最前，两段位移不同时发生
  const goAnswer = useCallback(
    async (decisionId: string): Promise<void> => {
      focusStage()
      await scrollTo('deck')
      store.goAnswer(decisionId)
    },
    [store, focusStage, scrollTo]
  )

  // ── 自动演示 ──
  const uiRef = useRef<DemoUi | null>(null)
  uiRef.current = {
    scrollTo,
    reviewDecisions,
    goAnswer
  }
  const [director] = useState(
    () =>
      new Director(
        store,
        () => uiRef.current!,
        () => ({
          pace: kRef.current.pace,
          typeMs: kRef.current.typeMs,
          reduced: mRef.current.reduced
        })
      )
  )
  useEffect(() => () => director.dispose(), [director])
  const demo = useSyncExternalStore(director.subscribe, director.getState, director.getState)
  const takeover = useCallback((): void => {
    director.takeover()
  }, [director])

  useReplay(() => {
    director.stop()
    store.reset()
    void scrollTo('top')
  })

  // 调试与自动化：开发时可以在控制台里用 window.__today 驱动同一套入口
  if (import.meta.env.DEV) {
    ;(window as unknown as { __today?: unknown }).__today = { store, director }
  }

  // ── 键盘：本页统一处理（牌堆的 J / K / 数字 / Enter / E / S / Z / Esc，另加 B 简报、N 快速添加） ──
  useStageKeydown((e) => {
    takeover()
    if (e.repeat) return
    const target = e.target as HTMLElement | null
    // 焦点在按钮上时，Enter 和空格交给按钮本身
    if (
      target?.closest('button, a, [role="button"], [role="radio"]') &&
      (e.key === 'Enter' || e.key === ' ')
    ) {
      return
    }
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
    if (key === 'b') {
      store.setBriefing(!store.getState().briefing.expanded)
      e.preventDefault()
      return
    }
    if (key === 'n' || key === '/') {
      inputRef.current?.focus({ preventScroll: true })
      void scrollTo('doing')
      e.preventDefault()
      return
    }
    if (key === 'z') {
      const blocker = store.undoBlocker()
      if (blocker) {
        store.say(blocker, 'warn')
        e.preventDefault()
        return
      }
    }
    if (handleDeckKey(store.deck, e)) e.preventDefault()
  })

  const onBriefingAction = (a: BriefingAction): void => {
    takeover()
    if (a.type === 'review-decisions') reviewDecisions()
    else if (a.type === 'next-step' && a.decisionId) {
      store.deck.promote(a.decisionId)
      reviewDecisions()
    } else if (a.type === 'open-meeting') void scrollTo('agenda')
  }

  const onOpenDeadline = (item: AgendaItem): void => {
    if (item.link.kind === 'decision') {
      if (
        store.deck
          .getState()
          .queue.some((q) => q.card.id === (item.link as { decisionId: string }).decisionId)
      ) {
        store.deck.promote(item.link.decisionId)
        focusStage()
        void scrollTo('deck')
      }
    } else if (item.link.kind === 'task') {
      const title = item.link.title
      const task = store.getState().tasks.find((t) => t.title === title)
      if (task) {
        store.toggleExpanded(task.id, true)
        void scrollTo({ task: task.id })
      } else {
        inputRef.current?.focus({ preventScroll: true })
        void scrollTo('doing')
      }
    }
  }

  const briefing = useMemo(() => todayBriefing(deckState.queue.length), [deckState.queue.length])

  return (
    <div
      ref={rootRef}
      className="relative"
      data-today=""
      data-today-frozen={state.frozen ? 'true' : 'false'}
      onPointerDownCapture={(e) => {
        if (!(e.target as HTMLElement).closest('[data-demo-bar]')) takeover()
      }}
      onWheelCapture={takeover}
    >
      <div ref={stickyRef} className="td-sticky pt-1">
        <DemoBar
          demo={demo}
          onPlay={() => {
            director.play()
            focusStage()
          }}
          onPause={() => director.pause('button')}
          onResume={() => {
            director.resume()
            focusStage()
          }}
          onStop={() => director.stop()}
        />
        <PageHeader top={top} date={briefing.date} />
      </div>

      <LayoutGroup>
        <div className="pt-3">
          <BriefingBar
            kind="morning"
            briefing={briefing}
            count={deckState.queue.length}
            hideMark
            expanded={state.briefing.expanded}
            onExpandedChange={(v) => {
              takeover()
              store.setBriefing(v)
            }}
            revealed={state.briefing.revealed}
            onRevealedChange={(v) => store.setRevealed(v)}
            playKey={state.briefing.playKey}
            onAction={onBriefingAction}
          />
        </div>

        <BriefingPushDown className="mt-6">
          <NeedsMeSection deck={store.deck} deckState={deckState} pageNotice={state.notice} />
        </BriefingPushDown>

        <BriefingPushDown className="mt-7">
          <DoingSection
            store={store}
            state={state}
            inputRef={inputRef}
            onTakeover={takeover}
            onGoAnswer={(id) => void goAnswer(id)}
          />
        </BriefingPushDown>

        <BriefingPushDown className="mt-7">
          <AgendaSection deadlines={state.deadlines} onOpenDeadline={onOpenDeadline} />
        </BriefingPushDown>
        <BriefingPushDown className="mt-6 pb-16">
          <p className="text-micro leading-5 text-ink-fg-3">
            键盘：<kbd className="font-mono text-ink-fg-2">↵</kbd> 推荐项 ·{' '}
            <kbd className="font-mono text-ink-fg-2">1</kbd>–
            <kbd className="font-mono text-ink-fg-2">4</kbd> 选项 ·{' '}
            <kbd className="font-mono text-ink-fg-2">S</kbd> 放一边 ·{' '}
            <kbd className="font-mono text-ink-fg-2">Z</kbd> 撤销 ·{' '}
            <kbd className="font-mono text-ink-fg-2">J</kbd>{' '}
            <kbd className="font-mono text-ink-fg-2">K</kbd> 换牌 ·{' '}
            <kbd className="font-mono text-ink-fg-2">B</kbd> 简报 ·{' '}
            <kbd className="font-mono text-ink-fg-2">N</kbd> 快速添加。先点一下页面空白处再按键。
          </p>
        </BriefingPushDown>
      </LayoutGroup>

      {/* 撤销条贴在舞台底部：出现、消失都不推动页面上的内容 */}
      <div className="pointer-events-none sticky bottom-3 z-40 h-0">
        <div className="pointer-events-auto absolute inset-x-0 bottom-0">
          <UndoTray store={store.deck} />
        </div>
      </div>
    </div>
  )
}
