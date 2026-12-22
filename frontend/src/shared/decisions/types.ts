// 决策牌堆的共享类型。契约：docs/plans/matters-assistant/shared-layer-contract.md 第 3 节。
// 视图模型是界面层的超集：设计方案 6.5 的七种卡，加若干可选块。
// 读模型 GET /api/decisions 的映射产出全部七种，可选块只填 send 卡的草稿；原型的卡片填满全部。
// 本文件只放类型和字面量联合。

import type { RefObject } from 'react'

import type { ActivityOutput } from '@shared/agent-activity/types'
import type { DecisionItemDto, DecisionListData } from '@shared/types/openapi.gen'

export type { DecisionItemDto, DecisionListData }

// ── 读模型 ──────────────────────────────────────────────────────────────

export type DecisionDtoKind = DecisionItemDto['kind']
export type DecisionBucket = DecisionItemDto['bucket']
export type DecisionUrgency = DecisionItemDto['urgency']
export type DecisionAnswerable = DecisionItemDto['answerable']
export type DecisionAnswerableReason = NonNullable<DecisionItemDto['answerable_reason']>
export type DecisionApprovalSource = NonNullable<DecisionItemDto['approve']>['approval_source']

/** GET /api/decisions 的查询参数（读模型契约 8.1） */
export interface DecisionQueryParams {
  kind?: readonly DecisionDtoKind[]
  bucket?: DecisionBucket
  /** 事项公开编号 MAT-xxxx */
  matter?: string
  limit?: number
}

/** 牌堆所在的页面。事项页上人已经在这件事项里，牌面不出「去事项页」 */
export type DecisionSurface = 'today' | 'matter'

// ── 视图模型 ────────────────────────────────────────────────────────────

/** 设计方案 6.5 的七种卡 */
export type DecisionKind = 'review' | 'answer' | 'approve' | 'send' | 'start' | 'reminder' | 'close'

/** 产品接真实接口时用的动作。原型卡片的选项不带 verb */
export type DecisionVerb =
  | 'accept'
  | 'reject'
  | 'resolve'
  | 'snooze'
  | 'dismiss'
  | 'reply'
  | 'approve'
  | 'deny'
  | 'start'
  | 'decline'

/**
 * 选项在牌堆里的作用：
 * commit 作答；outbound 对外动作，先「待确认」一拍；edit-send 改草稿再发；
 * expand 批量卡逐封查看；select-items 审阅卡逐项选择；rejudge 过期卡让助手重新判断；
 * later 放一边；open 去来源处理；retry 重新判断能否作答（只重新请求读模型）。
 */
export type DecisionOptionRole =
  | 'commit'
  | 'outbound'
  | 'edit-send'
  | 'expand'
  | 'select-items'
  | 'rejudge'
  | 'later'
  | 'open'
  | 'retry'

export type DecisionOptionTone = 'default' | 'quiet' | 'danger'

export interface DecisionOptionModel {
  id: string
  label: string
  /** 选项下的一句补充，例如规则的适用范围 */
  hint?: string
  tone: DecisionOptionTone
  role: DecisionOptionRole
  verb?: DecisionVerb
  /** 回答问题时，选的是 answer.options 里的第几项 */
  pickIndex?: number
}

/** 牌面上的来源链接。渲染成按钮，不带 href 属性；href 只作为交给 onOpenLink 的目标 */
export interface DecisionLinkModel {
  label: string
  href: string
  /** 来源类别，决定图标 */
  source?: 'mail' | 'teams' | 'notion' | 'kos' | 'library' | 'calendar' | 'browser' | 'computer'
}

/** 对外动作的草稿（可选块） */
export interface DecisionDraft {
  id: string
  channel: 'email' | 'teams'
  to: string[]
  cc?: string[]
  subject?: string
  /** Teams 的会话名 */
  conversation?: string
  body: string
}

/** 审阅卡的字段改动（可选块） */
export interface DecisionFieldChange {
  field: string
  from: string
  to: string
}

/** 过期信息（可选块） */
export interface DecisionStale {
  reason: string
  basis: string
}

/** 牌面视图模型。所有字符串都按纯文本渲染（S5） */
export interface DecisionCardModel {
  id: string
  kind: DecisionKind
  /** 读模型的分桶；牌堆只收 waiting */
  bucket: DecisionBucket
  urgency: DecisionUrgency
  /** 不是 yes 时不出作答类选项（S4） */
  answerable: DecisionAnswerable
  answerableReason: DecisionAnswerableReason | null
  /** 来源行：哪个事项、怎么发现的、从什么时候开始等 */
  source: { matterTitle: string; via: string; sinceMs: number }
  /** 事项公开编号，深链用 */
  matterId: string | null
  title: string
  /** 两三行背景 */
  context: string[]
  links: DecisionLinkModel[]
  /** 推荐选项的 id；没有推荐时为 null */
  recommendedId: string | null
  /** 推荐项在前，其后按数字键顺序 */
  options: DecisionOptionModel[]
  /** 能不能写自由输入（给助手的话、回答问题的自由回答） */
  freeText: boolean

  // 可选块。读模型映射只填 send 卡的 drafts
  drafts?: DecisionDraft[]
  changes?: DecisionFieldChange[]
  stale?: DecisionStale
  outputs?: ActivityOutput[]
  /** 为什么推荐，一句话 */
  why?: string
  /** 「以后都这样」生成的规则的适用范围 */
  ruleScope?: string

  /** 读模型原始条目；原型卡片没有 */
  dto?: DecisionItemDto
}

// ── 作答出口 ────────────────────────────────────────────────────────────

/** 一次作答 */
export interface DecisionChoice {
  optionId: string
  verb?: DecisionVerb
  pickIndex?: number
  /** 自由输入的内容 */
  note?: string
  /** 审阅卡逐项选择的结果，和 changes 一一对应 */
  acceptedChanges?: boolean[]
  /** 改过的草稿正文，键为草稿 id */
  draftBodies?: Record<string, string>
  /** 「以后都这样」的适用范围 */
  rule?: string
}

export type DecisionResult =
  | {
      status: 'ok'
      /** 对外动作：撤销窗口还剩多久（毫秒，按出口自己的时钟）。不给就没有撤销 */
      undoMs?: number
      /** 撤销、停止其余时交回出口的凭据，牌堆不解读 */
      receipt?: string
    }
  /** 来源已变（已被别处处理、来源已没了、审批已失效） */
  | { status: 'conflict'; message?: string }
  | { status: 'failed'; message?: string }

/** 对外动作确认之后的进度，由出口回报 */
export type OutboundProgress =
  | { type: 'sending'; draftId: string; index: number; total: number }
  | { type: 'sent' }
  | { type: 'stopped'; sent: string[]; unsent: string[] }
  | { type: 'failed'; message?: string }
  /** 单封已经了结、不能再答：不放回牌堆 */
  | { type: 'conflict'; message?: string }

/** 重新判断的结果 */
export type RejudgeOutcome =
  | {
      kind: 'update'
      reason: string
      patch: Partial<Omit<DecisionCardModel, 'id' | 'kind' | 'stale'>>
    }
  | { kind: 'withdraw'; reason: string }

/**
 * 作答出口。只有 answer 必须提供；其余是可选能力，没提供的出口对应的选项和入口不显示。
 * 原型提供全部出口的模拟实现；产品在 1B 只实现有后端的几个。
 */
export interface DecisionActions {
  answer(card: DecisionCardModel, choice: DecisionChoice): Promise<DecisionResult>
  /** 放一边。没提供时只在本地移走，牌堆生命周期内不再出现 */
  setAside?(card: DecisionCardModel): Promise<DecisionResult>
  /** 撤销已经交给出口的作答。没提供时，交出去之后就不能撤销 */
  undo?(card: DecisionCardModel, receipt: string | undefined): Promise<DecisionResult>
  /** 撤回还在撤销窗口里的对外动作。没提供时用 undo */
  undoOutbound?(card: DecisionCardModel, receipt: string | undefined): Promise<DecisionResult>
  /** 确认对外动作。没提供时 outbound、edit-send、expand 选项不显示 */
  confirmOutbound?(
    card: DecisionCardModel,
    choice: DecisionChoice,
    report: (progress: OutboundProgress) => void
  ): Promise<DecisionResult>
  /** 批量发送时停止其余。没提供时不显示「停止其余」 */
  stopRest?(card: DecisionCardModel, receipt: string | undefined): Promise<DecisionResult>
  /** 让助手重新判断过期卡。没提供时不显示 rejudge 选项 */
  rejudge?(card: DecisionCardModel): Promise<RejudgeOutcome>
  /** 「先问个问题」。没提供时不显示这个出口 */
  ask?(card: DecisionCardModel, question: string): Promise<{ reply: string }>
}

// ── 牌堆状态机 ──────────────────────────────────────────────────────────

export type DeckDirection = 'right' | 'left'
export type DeckVia = 'key' | 'click' | 'drag' | 'auto'

/** 拖动松手时的状态，抛出从手松开的位置接着飞 */
export interface DragRelease {
  x: number
  rotate: number
  /** px/s，向右为正 */
  velocity: number
}

export interface DeckEntry {
  /** 牌堆内唯一；进入牌堆（初始、reset、sync、append）时分配，撤销或出口失败后回来的卡保留原 key */
  key: string
  card: DecisionCardModel
}

export type DeckEditMode = 'draft' | 'note' | 'ask'

/**
 * 交给出口的一次作答：
 * window 撤销窗口；committing 正在调用出口；done 出口返回 ok；
 * sending、sent、stopped 对外动作的发送进度；undone 已撤销；conflict、failed 出口失败。
 */
export type DeckPendingPhase =
  | 'window'
  | 'committing'
  | 'done'
  | 'sending'
  | 'sent'
  | 'stopped'
  | 'undone'
  | 'conflict'
  | 'failed'

export interface DeckPending {
  id: string
  entry: DeckEntry
  option: DecisionOptionModel
  choice: DecisionChoice
  outbound: boolean
  drafts: DecisionDraft[]
  phase: DeckPendingPhase
  /** 窗口总长和剩余（毫秒），只用于显示倒数 */
  totalMs: number
  leftMs: number
  /** 已经发出的草稿 id */
  sent: string[]
  receipt?: string
}

export interface DeckHistoryItem {
  id: string
  entry: DeckEntry
  option: DecisionOptionModel
  direction: DeckDirection
  pendingId?: string
  note?: string
}

/** 牌堆顶部一句状态。文字由界面按 code 和 params 组织；params 里的字符串按纯文本渲染 */
export type DeckNoticeCode =
  | 'answered'
  | 'set-aside'
  | 'armed'
  | 'disarmed'
  | 'queued'
  | 'sent'
  | 'stopped-rest'
  | 'undone'
  | 'undo-refused'
  | 'nothing-to-undo'
  | 'rejudging'
  | 'rejudge-updated'
  | 'rejudge-withdrawn'
  | 'conflict'
  | 'failed'
  | 'cannot-confirm'
  | 'empty'
  | 'stale'
  | 'asked'

export interface DeckNotice {
  id: number
  code: DeckNoticeCode
  tone: 'info' | 'ok' | 'warn'
  params?: Record<string, string | number>
}

export interface DeckState {
  /** [0] 是前牌 */
  queue: DeckEntry[]
  handled: number
  armed: { key: string; optionId: string } | null
  editing: { key: string; mode: DeckEditMode } | null
  rejudging: Record<string, true>
  asks: Record<string, { question: string; reply?: string }>
  /** 审阅卡：每一项是否接受（缺省全部接受） */
  picks: Record<string, boolean[]>
  pickMode: Record<string, boolean>
  /** 批量卡：是否展开逐封查看 */
  expanded: Record<string, boolean>
  /** 改过的草稿正文，键为 `${entry.key}/${draft.id}` */
  draftEdits: Record<string, string>
  pending: DeckPending[]
  history: DeckHistoryItem[]
  notice: DeckNotice | null
}

export interface DeckActOpts {
  via?: DeckVia
  drag?: DragRelease
}

export type DeckEvent =
  | {
      type: 'answer'
      entry: DeckEntry
      option: DecisionOptionModel
      role: Extract<DecisionOptionRole, 'commit' | 'later'>
      direction: DeckDirection
      via: DeckVia
      drag?: DragRelease
      note?: string
      rule?: string
    }
  | { type: 'arm'; entry: DeckEntry; option: DecisionOptionModel; via: DeckVia }
  | { type: 'disarm'; entry: DeckEntry; reason: 'esc' | 'timeout' | 'switch' }
  | {
      type: 'queue'
      entry: DeckEntry
      option: DecisionOptionModel
      pending: DeckPending
      direction: DeckDirection
      via: DeckVia
      drag?: DragRelease
    }
  | { type: 'commit'; pending: DeckPending }
  | { type: 'settled'; pending: DeckPending }
  | { type: 'send'; pending: DeckPending; draft: DecisionDraft; index: number; total: number }
  | { type: 'sent'; pending: DeckPending }
  | { type: 'stop'; pending: DeckPending; sent: DecisionDraft[]; unsent: DecisionDraft[] }
  | { type: 'undo'; entry: DeckEntry; item: DeckHistoryItem; outbound: boolean; via: DeckVia }
  | { type: 'undo-refused'; reason: 'sent' | 'committed' | 'nothing' }
  | { type: 'cycle'; dir: 1 | -1; from: DeckEntry; to: DeckEntry; via: DeckVia }
  | { type: 'arrive'; entry: DeckEntry; at: 'bottom' | 'front'; moved: boolean }
  | { type: 'leave'; entry: DeckEntry; wasFront: boolean }
  | { type: 'stale'; entry: DeckEntry }
  | { type: 'rejudge-start'; entry: DeckEntry; via: DeckVia }
  | { type: 'rejudged'; entry: DeckEntry; outcome: RejudgeOutcome; wasFront: boolean }
  | { type: 'press'; entry: DeckEntry; option: DecisionOptionModel; via: DeckVia }
  | { type: 'edit'; entry: DeckEntry; mode: DeckEditMode }
  | { type: 'ask'; entry: DeckEntry; question: string }
  | { type: 'reply'; entry: DeckEntry; reply: string }
  | { type: 'empty' }
  | { type: 'reset'; queue: DeckEntry[] }

/** 牌堆时长（毫秒）。缺省值见契约 3.6 */
export interface DeckTiming {
  /** 普通作答交给出口前的撤销窗口；0 表示立即交出（原型用 0） */
  answerDelayMs: number
  /** 「待确认」多久不确认就退回 */
  armMs: number
  /** 进入「待确认」后多久才接受确认；0 表示立即接受 */
  armSettleMs: number
  /** 对外动作发完后撤销条停留多久 */
  lingerMs: number
}

/** 时钟可注入：测试用假时钟，原型按实验台慢放换算 */
export interface DeckClock {
  after(ms: number, fn: () => void): () => void
}

export interface DecisionDeckStoreOptions {
  cards: readonly DecisionCardModel[]
  actions: DecisionActions
  clock?: DeckClock
  timing?: Partial<DeckTiming>
}

/** 牌堆状态机。真人操作、键盘和脚本演示调用同一批方法，用 via 区分 */
export interface DecisionDeckStore {
  /** 创建时传入的出口，原样挂出。只给界面的选择器判断显示什么用，界面不得直接调用其中的出口 */
  readonly actions: DecisionActions
  getState(): DeckState
  subscribe(listener: () => void): () => void
  on(listener: (e: DeckEvent) => void): () => void

  // 外部驱动
  /** 换一副牌（重置一切，包括撤销窗口里的作答）。只给原型和测试用，产品用 sync */
  reset(cards?: readonly DecisionCardModel[]): void
  /**
   * 用最新一次查询结果对齐：新卡加到底部，消失的卡撤下，内容变了的原地替换，前牌不跳。
   * 已经抛出的卡（撤销窗口里、提交中、已提交、放一边）不加回；完整规则见契约 3.5
   */
  sync(cards: readonly DecisionCardModel[]): void
  append(card: DecisionCardModel, at?: 'bottom' | 'front'): DeckEntry
  /**
   * 点名把一张卡调到最前（契约 3.5 的取回表）：
   * - 在牌堆里：提到最前，用牌堆里那张，不用 fallback。
   * - 不在牌堆里、没给 fallback：不动。
   * - 不在牌堆里、从没被抛出过：把 fallback 加到最前。
   * - 放一边的卡（本地放一边，或 setAside 出口已返回 ok）：解除放一边，把 fallback 作为新卡
   *   加到最前；已处理数减一（不低于 0），撤销栈里那次放一边去掉。
   * - 有没结束的作答（撤销窗口里、提交中、逐封发送中）：不动，不出第二张。
   * - 已经作答并提交，或按冲突撤下：不动。
   */
  promote(cardId: string, fallback?: DecisionCardModel): void
  replaceCard(key: string, card: DecisionCardModel): void
  setTiming(timing: Partial<DeckTiming>): void

  // 与真人操作相同的入口
  next(opts?: DeckActOpts): void
  prev(opts?: DeckActOpts): void
  choose(optionId: string, opts?: DeckActOpts): void
  /** Enter：待确认时确认，过期卡重新判断，否则选推荐项；没有推荐项时不动 */
  primary(opts?: DeckActOpts): void
  /** 数字键：1 是第一个选项 */
  pickIndex(n: number, opts?: DeckActOpts): void
  setAside(opts?: DeckActOpts): void
  /** E：有草稿的卡改草稿，其余卡写自由输入；都不允许时不动 */
  edit(): void
  /** 先问个问题；没有 ask 出口时不动 */
  ask(): void
  setEditing(mode: DeckEditMode | null): void
  escape(): void
  confirm(opts?: DeckActOpts): void
  undo(opts?: DeckActOpts): void
  undoPending(pendingId: string): void
  stopRest(pendingId: string): void
  submitNote(text: string): void
  setDraftBody(key: string, draftId: string, body: string): void
  togglePick(key: string, index: number): void
  /** 卸载：窗口里还没交出的普通作答立即交给出口，然后停掉所有计时 */
  dispose(): void
}

// ── 组件和 hook ─────────────────────────────────────────────────────────

/** 牌堆的场景旋钮。缺省值见契约 4.1；原型把调参面板的值传进来 */
export interface DeckTuning {
  cardWidth: number
  cardHeight: number
  compactHeight: number
  peekOffset: number
  peekScale: number
  dragThreshold: number
  dragTilt: number
  throwTravel: number
}

export type DeckDensity = 'full' | 'compact'

export interface DecisionDeckProps {
  store: DecisionDeckStore
  /** full：「今天」页一栏；compact：托盘弹窗、迷你窗 */
  density?: DeckDensity
  width?: number
  height?: number
  /** 为真时认领键盘；同屏只有最晚认领的一副牌响应 */
  keyboard?: boolean
  /** 焦点在这个元素内时才接键盘；缺省是牌堆自己的根节点。原型传舞台元素 */
  keyboardRoot?: RefObject<HTMLElement | null>
  /** 顶部的助手标记和计数 */
  header?: boolean
  /** 牌堆下方的撤销条 */
  undoTray?: boolean
  /** 牌堆下方「后面还有 N 张」和按键提示 */
  footer?: boolean
  tuning?: Partial<DeckTuning>
  /** 打开来源（role 为 open 的选项） */
  onOpen?: (card: DecisionCardModel) => void
  /** 点牌面上的来源链接；没提供时链接只显示、不可点 */
  onOpenLink?: (card: DecisionCardModel, link: DecisionLinkModel) => void
  /** 重新请求读模型（role 为 retry 的选项） */
  onRetry?: () => void
  className?: string
}

/** useDecisionQueue 的返回值 */
export interface DecisionQueueResult {
  cards: DecisionCardModel[]
  data: DecisionListData | undefined
  isLoading: boolean
  isError: boolean
  /** 有来源读取失败或被截断，界面要提示列表可能不全 */
  partial: boolean
  refetch: () => void
}
