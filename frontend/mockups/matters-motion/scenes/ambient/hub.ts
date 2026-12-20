// 环境表面的共用状态：在场状态、哪些卡点亮了哪些表面、待送达的卡、系统通知、在做的任务。
//
// 「需要我」队列本身是一个共享层的牌堆状态机（经 scenes/deck/api.ts 的 useDeck 创建），
// 托盘弹窗、迷你窗、通知都读它、改它，所以在任一表面作答，其他表面自然同步。
// 这里只管送达（spec §6.6 的送达表）：
//   - 一件事来了：按「紧急程度 × 在场状态」查 rhythm/delivery.ts 的 OUTCOMES，
//     要么立刻放进队列并点亮对应的表面（signals），要么先放进「待送达」，等条件满足再送。
//   - signals 按卡 id 记：这张卡点亮了托盘（圆点或角标）、迷你窗要不要展开。
//     托盘图标、迷你窗的展开都由 signals 推出来，不是另存一份。
//
// 纯 TypeScript，不依赖 React；React 侧用 useAmbientHub / useHubState（hooks.ts）。

import type { AssistantState } from '@shared/agent-activity'
import i18n from '@shared/i18n'

import { type TaskStatus, decisionById } from '../../fixtures'
import type { DecisionDeckStore, DeckCard, DeckEvent, TextCtx } from '../deck/api'
import { describeDraftList, toDecisionModel } from '../deck/api'
import type { RunVariantId } from '../run/api'
import {
  OUTCOMES,
  PRESENCES,
  URGENCIES,
  type Outcome,
  type Presence,
  type Urgency,
  type When,
  resolveOutcome
} from '../rhythm/delivery'
import { INITIAL_CARDS, POOLS, TASK_POOL, runQuestionCard, uniqueCard } from './data'

// ── 类型 ──────────────────────────────────────────────────────────────────

/** 一张卡点亮了哪些表面 */
export interface Signal {
  /** dot：圆点；badge：只有角标数字（屏幕共享时）；null：托盘不动 */
  tray: 'dot' | 'badge' | null
  /** 迷你窗是否因为它展开成紧凑牌 */
  mini: boolean
}

export interface HeldItem {
  id: string
  card: DeckCard
  urgency: Urgency
  when: When
  /** 写给人看的原因，例如「等到出现停顿」 */
  reason: string
}

export interface BannerModel {
  id: number
  cardId: string
  /** 专注或会议中：不显示内容预览，只有「打开」 */
  masked: boolean
  /** ask：显示推荐选项和「打开」；armed：对外动作已进入待确认，提示回到 App 里确认 */
  stage: 'ask' | 'armed'
}

export interface TaskSpec {
  id: string
  title: string
  variant: RunVariantId
}

export interface TaskView {
  id: string
  title: string
  mark: AssistantState
  status: TaskStatus
  line: string
  step?: { index: number; total: number }
  outputs?: number
}

export interface LogLine {
  id: number
  time: string
  text: string
  tone: 'plain' | 'muted' | 'warn' | 'ok'
}

export interface HubState {
  presence: Presence
  /** 按卡 id */
  signals: Record<string, Signal>
  held: HeldItem[]
  banner: BannerModel | null
  popupOpen: boolean
  quickOpen: boolean
  /** 今天已经发出的主动通知数（计入打扰预算） */
  used: number
  /** 托盘亮起的次数：每加一，托盘图标播一次不打扰的提示 */
  trayFlash: number
  taskSpecs: TaskSpec[]
  taskViews: Record<string, TaskView>
  /** 最近一次送达的一句话读数 */
  lastDelivery: string | null
  log: LogLine[]
}

export const MAX_TASKS = 3

const PRESENCE_LABEL = Object.fromEntries(PRESENCES.map((p) => [p.id, p.label])) as Record<
  Presence,
  string
>
const URGENCY_LABEL = Object.fromEntries(URGENCIES.map((u) => [u.id, u.label])) as Record<
  Urgency,
  string
>

export const WHEN_REASON: Record<When, string> = {
  now: '现在',
  pause: '等到出现停顿',
  'after-dnd': '免打扰结束后第一时间送达',
  'next-check': '并入下一次查看',
  'next-briefing': '并入下一次简报',
  morning: '并入晨间简报',
  hidden: '不显示'
}

/** 事件记录不在 React 里，文案按当前界面语言现取 */
function textCtx(): TextCtx {
  return { t: i18n.t.bind(i18n), locale: i18n.language }
}

function clock(): string {
  const d = new Date()
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

const SILENT: Outcome = {
  text: '放进队列',
  banner: null,
  tray: null,
  mini: false,
  when: 'now',
  counts: false
}

function initialSignals(): Record<string, Signal> {
  return Object.fromEntries(INITIAL_CARDS.map((c) => [c.id, { tray: 'dot', mini: true } as Signal]))
}

// ── 状态机 ────────────────────────────────────────────────────────────────

export interface HubConfig {
  /** 每日主动通知上限 */
  budget: number
  /** 牌堆默认的「待确认」退回时长 */
  armMs: number
  /** 在通知上触发的待确认退回时长 */
  bannerArmMs: number
}

export class AmbientHub {
  readonly deck: DecisionDeckStore
  config: HubConfig = { budget: 6, armMs: 4000, bannerArmMs: 8000 }
  /** 运行中的任务停在一张卡上时，答完这张卡要通知它继续 */
  readonly answerTask = new Map<string, () => void>()

  private state: HubState
  private listeners = new Set<() => void>()
  private serial = 0
  private logSerial = 0
  private bannerSerial = 0
  private taskSerial = 0
  private cardTask = new Map<string, string>()
  private cursor: Record<Urgency, number> = { now: 0, today: 0, later: 0 }

  constructor(deck: DecisionDeckStore) {
    this.deck = deck
    this.state = this.fresh()
  }

  private fresh(): HubState {
    return {
      presence: 'idle',
      signals: initialSignals(),
      held: [],
      banner: null,
      popupOpen: false,
      quickOpen: false,
      used: 0,
      trayFlash: 0,
      taskSpecs: [],
      taskViews: {},
      lastDelivery: null,
      log: []
    }
  }

  // ── 订阅 ──

  getState = (): HubState => this.state

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private set(patch: Partial<HubState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  private note(text: string, tone: LogLine['tone'] = 'plain'): void {
    const line: LogLine = { id: ++this.logSerial, time: clock(), text, tone }
    this.set({ log: [line, ...this.state.log].slice(0, 40) })
  }

  /** 接上牌堆事件；返回取消函数 */
  attach = (): (() => void) => this.deck.on(this.onDeckEvent)

  // ── 牌堆事件 → 表面同步 ──

  private onDeckEvent = (e: DeckEvent): void => {
    switch (e.type) {
      case 'answer': {
        const card = e.entry.card
        this.note(
          e.role === 'later'
            ? `放一边：${card.title}`
            : `已作答「${e.option.label}」：${card.title}`,
          e.role === 'later' ? 'muted' : 'ok'
        )
        // 任务停在这张卡上：答完继续跑（放一边不算回答）
        const taskId = this.cardTask.get(card.id)
        if (taskId && e.role === 'commit') this.answerTask.get(taskId)?.()
        this.dropBannerFor(card.id)
        return
      }
      case 'queue':
        this.dropBannerFor(e.entry.card.id)
        return
      // 撤销窗口多长由模拟出口返回，出口返回（settled）时才知道
      case 'settled':
        if (e.pending.outbound && e.pending.phase === 'window') {
          this.note(
            `已排队：${describeDraftList(textCtx(), e.pending.drafts)}，${Math.ceil(e.pending.totalMs / 1000)} 秒内可以撤销`,
            'warn'
          )
        }
        return
      case 'arm':
        this.note(`待确认：${e.entry.card.title}，还没有发出`, 'warn')
        if (this.state.banner?.cardId === e.entry.card.id) {
          this.set({ banner: { ...this.state.banner, stage: 'armed' } })
        }
        return
      case 'disarm':
        this.note('待确认已退回：什么都没有发出', 'muted')
        return
      case 'send':
        this.note(`已发送：${describeDraftList(textCtx(), [e.draft])}`, 'ok')
        return
      case 'undo':
        this.note(`已撤销：${e.entry.card.title}，卡片回到队列最前`, 'plain')
        return
      case 'reset':
        return
      default:
        return
    }
  }

  private dropBannerFor(cardId: string): void {
    if (this.state.banner?.cardId === cardId) this.set({ banner: null })
  }

  // ── 送达 ──

  /** 一件事来了：按送达表决定放进队列、还是先待着 */
  deliver(card: DeckCard, urgency: Urgency): void {
    const { presence, used } = this.state
    const { outcome, overBudget } = resolveOutcome(urgency, presence, used, this.config.budget)
    const head = `${URGENCY_LABEL[urgency]} · ${PRESENCE_LABEL[presence]}`
    const text = overBudget
      ? `已超出今日 ${this.config.budget} 条上限，并入下一次简报`
      : outcome.text
    this.set({ lastDelivery: `${head}：${text}` })
    this.note(`${head}：${text}。${card.question}`, overBudget ? 'warn' : 'plain')
    if (outcome.when === 'now' || outcome.when === 'hidden') {
      this.admit(card, outcome.when === 'hidden' ? SILENT : outcome)
    } else {
      this.set({
        held: [
          ...this.state.held,
          {
            id: `h${++this.serial}`,
            card,
            urgency,
            when: outcome.when,
            reason: WHEN_REASON[outcome.when]
          }
        ]
      })
    }
  }

  /** 放进队列并点亮表面 */
  private admit(card: DeckCard, outcome: Outcome): void {
    const lit = outcome.tray !== null
    const signals = { ...this.state.signals, [card.id]: { tray: outcome.tray, mini: outcome.mini } }
    const popupOpen = this.state.popupOpen
    let banner = this.state.banner
    let popupSuppressed = false
    if (outcome.banner) {
      if (popupOpen) {
        // 托盘弹窗开着：人已经在看队列，不再另弹通知，只更新计数
        popupSuppressed = true
      } else {
        banner = {
          id: ++this.bannerSerial,
          cardId: card.id,
          masked: outcome.banner === 'masked',
          stage: 'ask'
        }
      }
    }
    this.set({
      signals,
      banner,
      used: this.state.used + (outcome.counts ? 1 : 0),
      trayFlash: this.state.trayFlash + (lit ? 1 : 0)
    })
    this.deck.append(toDecisionModel(card))
    if (popupSuppressed) this.note('托盘弹窗开着：不再另弹通知，只更新计数', 'muted')
  }

  /** 来一件事：从对应紧急程度的来信里依次取 */
  trigger(urgency: Urgency): void {
    const pool = POOLS[urgency]
    const n = this.cursor[urgency]++
    const card = uniqueCard(pool[n % pool.length]!, Math.floor(n / pool.length))
    this.deliver(card, urgency)
  }

  setPresence(next: Presence): void {
    const prev = this.state.presence
    if (prev === next) return
    this.set({ presence: next })
    this.note(`在场状态：${PRESENCE_LABEL[next]}`, 'muted')
    if (next === 'sharing' && this.state.banner) this.set({ banner: null })

    const held = this.state.held
    if (prev === 'dnd') {
      // 免打扰结束：「等不了」的按新状态重新送达；简报并入的进队列
      const again = held.filter((h) => h.when === 'after-dnd')
      const brief = held.filter((h) => h.when === 'next-briefing' || h.when === 'morning')
      this.set({ held: held.filter((h) => !again.includes(h) && !brief.includes(h)) })
      for (const h of again) this.deliver(h.card, 'now')
      this.mergeBriefing(brief, '免打扰结束，晨间简报送达')
    }
    if (next === 'idle') this.flushPause()
  }

  /** 出现停顿：等停顿的「今天内」的事，按在桌前的方式送达 */
  flushPause(): void {
    const waiting = this.state.held.filter((h) => h.when === 'pause')
    if (waiting.length === 0) return
    this.set({ held: this.state.held.filter((h) => !waiting.includes(h)) })
    this.note(`出现停顿：送达 ${waiting.length} 件今天内的事`, 'ok')
    for (const h of waiting) {
      const o = OUTCOMES.today.idle
      this.set({ lastDelivery: `${URGENCY_LABEL.today} · 出现停顿：${o.text}` })
      this.admit(h.card, o)
    }
  }

  /** 到了下一次查看或简报：待着的都放进队列（不点亮表面） */
  flushBriefing(): void {
    const rest = this.state.held.filter(
      (h) => h.when === 'next-check' || h.when === 'next-briefing' || h.when === 'morning'
    )
    if (rest.length === 0) return
    this.set({ held: this.state.held.filter((h) => !rest.includes(h)) })
    this.mergeBriefing(rest, '简报或查看送达')
  }

  private mergeBriefing(items: HeldItem[], why: string): void {
    if (items.length === 0) return
    this.note(`${why}：并入 ${items.length} 件，已放进队列，不点亮表面`, 'ok')
    for (const h of items) this.admit(h.card, SILENT)
  }

  // ── 表面 ──

  openPopup = (): void => {
    if (this.state.popupOpen) return
    this.set({ popupOpen: true, banner: null })
  }
  closePopup = (): void => {
    if (this.state.popupOpen) this.set({ popupOpen: false })
  }
  togglePopup = (): void => {
    if (this.state.popupOpen) this.closePopup()
    else this.openPopup()
  }
  openQuick = (): void => this.set({ quickOpen: true })
  closeQuick = (): void => this.set({ quickOpen: false })

  dismissBanner = (reason?: 'timeout'): void => {
    if (!this.state.banner) return
    if (reason === 'timeout') this.note('通知自动收起：卡片仍在队列里', 'muted')
    this.set({ banner: null })
  }

  /**
   * 在通知上点按钮：推荐选项或「打开」。
   * 对外动作只会进入待确认（牌堆的 choose 对对外卡就是进入待确认），发送要回到 App 里确认。
   */
  bannerAct = (optionId: string | 'open'): void => {
    const b = this.state.banner
    if (!b) return
    if (optionId === 'open') {
      this.note('通知上点「打开」：唤起 App 并定位到这张卡（这里用托盘弹窗代替）', 'muted')
      this.openPopup()
      this.deck.promote(b.cardId)
      return
    }
    if (b.masked) return
    const queue = this.deck.getState().queue
    if (!queue.some((e) => e.card.id === b.cardId)) {
      this.set({ banner: null })
      return
    }
    this.deck.setTiming({ armMs: this.config.bannerArmMs })
    if (queue[0]?.card.id !== b.cardId) this.deck.promote(b.cardId)
    this.deck.choose(optionId, { via: 'click' })
    this.deck.setTiming({ armMs: this.config.armMs })
  }

  // ── 任务 ──

  startTask = (title?: string): boolean => {
    if (this.state.taskSpecs.length >= MAX_TASKS) return false
    const pick = TASK_POOL[this.taskSerial % TASK_POOL.length]!
    const id = `tk${++this.taskSerial}`
    const spec: TaskSpec = { id, title: title?.trim() || pick.title, variant: pick.variant }
    this.set({ taskSpecs: [...this.state.taskSpecs, spec] })
    this.note(`助手开始做：${spec.title}`, 'plain')
    return true
  }

  reportTask = (view: TaskView): void => {
    const prev = this.state.taskViews[view.id]
    if (
      prev &&
      prev.mark === view.mark &&
      prev.status === view.status &&
      prev.line === view.line &&
      prev.step?.index === view.step?.index &&
      prev.outputs === view.outputs
    ) {
      return
    }
    this.set({ taskViews: { ...this.state.taskViews, [view.id]: view } })
  }

  removeTask = (id: string): void => {
    const title = this.state.taskSpecs.find((t) => t.id === id)?.title
    const { [id]: _gone, ...views } = this.state.taskViews
    this.answerTask.delete(id)
    this.set({ taskSpecs: this.state.taskSpecs.filter((t) => t.id !== id), taskViews: views })
    if (title) this.note(`任务结束：${title}`, 'muted')
  }

  /** 运行停在一张决策卡上：这张卡也按送达表来（任务中途的提问算「今天内」） */
  taskNeedsMe = (taskId: string, decisionId: string): void => {
    if (decisionId !== 'dc-run-board' || !decisionById(decisionId)) return
    const card = runQuestionCard(taskId)
    this.cardTask.set(card.id, taskId)
    this.deliver(card, 'today')
  }

  // ── 重置 ──

  reset = (): void => {
    this.cursor = { now: 0, today: 0, later: 0 }
    this.taskSerial = 0
    this.cardTask.clear()
    this.answerTask.clear()
    this.state = { ...this.fresh(), log: [] }
    this.deck.reset(INITIAL_CARDS.map(toDecisionModel))
    this.deck.setTiming({ armMs: this.config.armMs })
    for (const fn of this.listeners) fn()
  }
}
