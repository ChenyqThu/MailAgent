// 把共用状态接到 React，并从中推出各表面要画的东西。

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import type { AssistantState } from '@shared/agent-activity'

import { useKnobs } from '../../lab'
import type { TrayState } from '../../parts/TrayGlyph'
import {
  type DecisionDeckStore,
  type DeckEntry,
  type DeckState,
  deckHeadline,
  deckKnobs,
  useTextCtx
} from '../deck/api'
import { INITIAL_CARDS } from './data'
import { AmbientHub, type HubState, type TaskView } from './hub'
import { knobs } from './tokens'

/** 一份共用状态：牌堆（「需要我」队列）和送达中枢 */
export function useAmbientHub(deck: DecisionDeckStore): AmbientHub {
  const k = useKnobs(knobs)
  const kd = useKnobs(deckKnobs)
  const [hub] = useState(() => new AmbientHub(deck))
  hub.config = { budget: k.budget, armMs: kd.armTimeout, bannerArmMs: k.bannerArm }
  useEffect(() => hub.attach(), [hub])
  return hub
}

export function useHubState(hub: AmbientHub): HubState {
  return useSyncExternalStore(hub.subscribe, hub.getState, hub.getState)
}

export { INITIAL_CARDS }

export interface SurfaceStatus {
  mark: AssistantState
  /** 一句状态：「2 件事需要我」「助手正在做 3 件事」「没有事情在等」 */
  label: string
  /** 第二行：另有几件事在做，或当前步骤 */
  sub?: string
  count?: number
}

/** 在做的任务：运行中和停在一张卡上的 */
export function activeTasks(views: Record<string, TaskView>, order: readonly string[]): TaskView[] {
  return order.map((id) => views[id]).filter((v): v is TaskView => Boolean(v))
}

/**
 * 一句状态。waitingCount > 0 时说「需要我」；否则看有没有任务在做；再否则「没有事情在等」。
 * headline 缺省按件数写；托盘弹窗和迷你窗展开时传牌堆自己的那句，和主窗口一致。
 */
export function statusFor(
  waitingCount: number,
  tasks: readonly TaskView[],
  headline?: string
): SurfaceStatus {
  const live = tasks.filter((t) => t.status === 'running' || t.status === 'needs-me')
  if (waitingCount > 0) {
    return {
      mark: 'waiting',
      label: headline ?? `${waitingCount} 件事需要我`,
      count: waitingCount,
      sub: live.length > 0 ? `另有 ${live.length} 件事在做` : undefined
    }
  }
  if (live.length > 0) {
    const focus = live.find((t) => t.status === 'running') ?? live[0]!
    return {
      mark: focus.mark === 'waiting' ? 'running' : focus.mark,
      label: `助手正在做 ${live.length} 件事`,
      sub: focus.line
    }
  }
  const done = tasks.find((t) => t.mark === 'done')
  if (done) return { mark: 'done', label: `已完成 · ${done.outputs ?? 3} 份产出`, sub: done.title }
  return { mark: 'resting', label: '没有事情在等' }
}

export interface AmbientView {
  hub: HubState
  deck: DeckState
  queue: DeckEntry[]
  /** 托盘亮着的卡数 / 其中只有角标的卡数 */
  trayLit: number
  trayBadge: number
  trayState: TrayState
  /** 点亮了迷你窗的卡数 */
  miniLit: number
  /** 点亮了托盘或迷你窗的卡数：迷你窗收起时说的「N 件事需要我」 */
  signaled: number
  /** 迷你窗：hidden 屏幕共享 / deck 展开成紧凑牌 / step 收起 */
  miniView: 'hidden' | 'deck' | 'step'
  tasks: TaskView[]
  runningCount: number
  /** 牌堆自己的那句：「2 件事需要我」「已处理 1 · 还剩 1」 */
  headline: string
}

export function useAmbientView(hub: AmbientHub, deck: DecisionDeckStore): AmbientView {
  const hs = useHubState(hub)
  const ds = useSyncExternalStore(deck.subscribe, deck.getState, deck.getState)
  const ctx = useTextCtx()
  const headline = deckHeadline(ctx, ds)
  return useMemo(() => {
    const queue = ds.queue
    const lit = queue.filter((e) => hs.signals[e.card.id])
    const trayItems = lit.filter((e) => hs.signals[e.card.id]!.tray)
    const trayBadge = trayItems.filter((e) => hs.signals[e.card.id]!.tray === 'badge').length
    const miniLit = lit.filter((e) => hs.signals[e.card.id]!.mini).length
    const tasks = activeTasks(
      hs.taskViews,
      hs.taskSpecs.map((t) => t.id)
    )
    const runningCount = tasks.filter(
      (t) => t.status === 'running' || t.status === 'needs-me'
    ).length
    const trayState: TrayState =
      trayItems.length > 0 ? 'attention' : runningCount > 0 ? 'working' : 'calm'
    return {
      hub: hs,
      deck: ds,
      queue,
      trayLit: trayItems.length,
      trayBadge,
      trayState,
      miniLit,
      signaled: lit.filter((e) => hs.signals[e.card.id]!.tray || hs.signals[e.card.id]!.mini)
        .length,
      miniView: hs.presence === 'sharing' ? 'hidden' : miniLit > 0 ? 'deck' : 'step',
      tasks,
      runningCount,
      headline
    }
  }, [hs, ds, headline])
}
