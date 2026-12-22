// 标签的状态单源。
//
// 只有邮件、事项、任务、AI 对话、资料库五个主菜单有标签（一个标签 = 一个打开的对象），各管各的：
// 数量上限、淘汰、最近关闭、当前停在哪个标签，都只在本主菜单里算。「新标签页」（搜索）和内置
// 浏览器全应用各只有一个，归打开它的那个主菜单（`home`），从别处再打开就挪过去 —— 这也是
// 其他主菜单唯一可能出现标签的情形。
//
// `domain` = 现在在哪个主菜单；`selected` = 每个主菜单停在哪个标签上，没有记录 = 停在主菜单
// 自己的页面（空详情区 / 文件夹 / 新对话）。
//
// 🔴 单挂载切换，不是多实例并存（design.md §一）：切标签只换 targetId，详情组件树
// 只有一份。滚动位置 / 草稿快照 / 抽屉开合挂在标签描述符上，切回来由消费方恢复。
// 这个 store 只管「有哪些标签、谁是激活的、每个标签记着什么」，**不解释** draft 的
// 内容，也不出 toast（i18n 在调用方 —— 同 pinned-folders 的 toggle 返回 false 先例）。
//
// 时钟：`lastActiveAt` 用**单调**时间戳（`nextStamp`），不是裸 Date.now()。同一毫秒内
// 连开两个标签时裸时间戳会打平，LRU 就成了「谁在数组里靠前」的偶然结果；单调化之后
// 顺序恒定，测试也不用 fake timers。值仍是墙钟量级，UI 想显示「上次查看于…」可直接用。
//
// 跨窗口：**有意不挂 storage 监听**（对照 nav-shell / group-collapse / pinned-folders
// 那几个偏好 store）。标签集是这一个窗口的工作状态不是偏好，镜像到别的窗口只会让两个
// 窗口抢同一个 active。弹出窗（popout-mode）与 P5 轻窗（detached-mode）本来就不渲染
// 标签条，写侧一律由 tab-workspace-bridge 的 tabsInert() 短路。

import { create } from 'zustand'

// 只引类型：`import type` 编译期擦除，本模块运行时不依赖 registry（也就不拖 icon 桶）。
import type { NavDomain } from '@shared/navigation/registry'

// 形状换过一次（v1 是所有页面共用一条标签）。沿用同一个 key 原地覆盖：标签上挂着没发出去的
// 草稿，换 key 就要先把两份同时放进 localStorage，草稿大时正好写不下。
const KEY = 'mailagent.tabs.v1'
const SCHEMA_VERSION = 2

// ── 词表 ────────────────────────────────────────────────────────────────────

/** 标签的内容种类。`'search'`（「新标签页」）和 `'browser'` 是单例：targetId 恒为 0，标题由渲染侧
 *  按种类取，永不 locked；其余的标签语义（淘汰 / 关闭 / 找回 / 重启恢复）和对象标签一样。
 *
 *  `'chat'` 的 `targetId` 是 session id。还没发过第一条的新会话先用递减负数当临时 targetId
 *  （`nextTempChatId`），首发拿到真 id 后 `retargetTab` 换锚。
 *
 *  `'task'` 的 `targetId` 是任务编号；决策卡、放到稍后的建议不开标签。
 *
 *  `'file'` 的 `targetId` 是资料库文件 id；没有 id 的行（邮件附件的投影）不开标签。 */
export type TabKind = 'email' | 'matter' | 'task' | 'chat' | 'file' | 'search' | 'browser'

export const TAB_KINDS: readonly TabKind[] = [
  'email',
  'matter',
  'task',
  'chat',
  'file',
  'search',
  'browser'
]

export type SingletonTabKind = 'search' | 'browser'

/** 固定归某个主菜单的种类（= TabKind 减去两个单例）。 */
export type DomainTabKind = Exclude<TabKind, SingletonTabKind>

export function isSingletonKind(kind: TabKind): kind is SingletonTabKind {
  return kind === 'search' || kind === 'browser'
}

/** 单例标签的固定 targetId；去重靠 kind + targetId，不另加特判。 */
const SINGLETON_TARGET_ID = 0

/** 标签种类归哪个主菜单。 */
export const TAB_KIND_DOMAIN = {
  email: 'mail',
  matter: 'matters',
  task: 'tasks',
  chat: 'chats',
  file: 'library'
} as const satisfies Record<DomainTabKind, NavDomain>

/** 有标签的主菜单。 */
export type TabbedDomain = (typeof TAB_KIND_DOMAIN)[DomainTabKind]

const DOMAIN_TAB_KIND = {
  mail: 'email',
  matters: 'matter',
  tasks: 'task',
  chats: 'chat',
  library: 'file'
} as const satisfies Record<TabbedDomain, DomainTabKind>

export function isTabbedDomain(domain: NavDomain): domain is TabbedDomain {
  return Object.hasOwn(DOMAIN_TAB_KIND, domain)
}

/** 存档校验用。registry 加一个域而这里漏填，typecheck 当场红。 */
const NAV_DOMAIN_SET = {
  today: true,
  tasks: true,
  mail: true,
  calendar: true,
  matters: true,
  contacts: true,
  chats: true,
  groups: true,
  agents: true,
  reports: true,
  library: true,
  teams: true,
  ops: true,
  settings: true
} satisfies Record<NavDomain, true>

const DEFAULT_DOMAIN: NavDomain = 'today'

export type TabId = string
/** 每个主菜单最多同时开几个标签。 */
export const MAX_TABS_DEFAULT = 10
export const MAX_TABS_MIN = 4
export const MAX_TABS_MAX = 12

/** 草稿快照 —— store **不解释**内容，形状由消费方定。
 *  🔴 必须 JSON 可序列化：它跟着标签一起进 localStorage。真实草稿仍走后端草稿箱，
 *  这里只是「切回来时输入框里还是那些字」的快照。 */
export type DraftSnapshot = Record<string, unknown>

export interface TabDescriptor {
  /** 稳定 id = 去重键 = `${kind}:${targetId}`。 */
  readonly id: TabId
  readonly kind: TabKind
  readonly targetId: number
  /** 标题快照（避免标签条每次渲染都去查数据）。数据到位后消费方 `updateTab` 刷新。 */
  readonly title: string
  /** LRU 依据：最后一次成为激活标签的单调时间戳。 */
  readonly lastActiveAt: number
  /** 有关掉就没了的未保存现场（写回复中 / 草稿写了一半）→ 不参与自动淘汰（标签上画琥珀点）。
   *  判据单源在 tab-workspace-bridge::recomputeObjectTabLock。 */
  readonly locked: boolean
  /** 用户主动保留（Pin），与 composer / dirty 的 `locked` 保护相互独立。缺省 = 未保留：旧存档里的
   *  邮件标签是老版本每点一封自动开的，不是用户选的。只有邮件和文件标签有。 */
  readonly pinned?: boolean
  /** 只有两个单例标签有：归哪个主菜单。 */
  readonly home?: NavDomain
  readonly draft?: DraftSnapshot
  readonly drawerOpen: boolean
  readonly scrollTop: number
  /** 09-02 —— 这个对象标签绑定的 dock 会话（AI Chat 浮窗）。「问 AI」打开 dock / dock 开着切到本标签时：
   *  绑了就回到它，没绑就开新会话并在首发拿到真 id 后写回。只有 email / matter 标签会写（写侧
   *  tab-workspace-bridge::bindTabChatSession）。
   *  非空还兼作「这个标签绑着一段对话」的判据：J/K 不把它就地换掉（见 replaceActiveTab）。 */
  readonly chatSessionId?: number
}

export function tabId(kind: TabKind, targetId: number): TabId {
  return `${kind}:${targetId}`
}

/** 这个标签归哪个主菜单。 */
export function tabDomain({ kind, home }: Pick<TabDescriptor, 'kind' | 'home'>): NavDomain {
  return isSingletonKind(kind) ? (home ?? 'mail') : TAB_KIND_DOMAIN[kind]
}

/** 内置浏览器标签的稳定 id（单例 ⇒ 恒等于这一个）。 */
export const BROWSER_TAB_ID: TabId = tabId('browser', SINGLETON_TARGET_ID)

// ── 返回值契约 ──────────────────────────────────────────────────────────────

export interface EvictedTab {
  readonly id: TabId
  readonly title: string
}

/** openTab 的三种结局。调用方据此决定要不要提示（store 不认识 i18n）：
 *  - `activated`：已经开着，只是激活了它，不该出任何提示；
 *  - `opened`：开了新标签；`evicted` 非空 = 顺带**静默**关掉了谁（dogfood 轮4 拍板：
 *    满员驱逐不再出 toast —— 被挤掉的进最近关闭栈，⌘⇧T 可找回；evicted 信息保留
 *    给测试与将来可能的「刚关掉了 X」轻提示用）；
 *  - `rejected`：满了且**全部锁定**（写回复中 / 草稿写了一半），没开也没关，提示用户先关一个。 */
export type OpenTabResult =
  | { readonly outcome: 'activated'; readonly id: TabId }
  | { readonly outcome: 'opened'; readonly id: TabId; readonly evicted: readonly EvictedTab[] }
  | { readonly outcome: 'rejected'; readonly reason: 'all-locked' }

/** replaceActiveTab 比 openTab 多一种结局：当前标签**原位换了目标**（没开新的也没关旧的）。
 *  🔴 toast 判据仍然只看 `opened` 带 evicted / `rejected` 两支 —— 原位变身与 activated
 *  都是「用户自己按 J 换了一封」，出提示是噪音。 */
export type ReplaceTabResult =
  | OpenTabResult
  | { readonly outcome: 'replaced'; readonly id: TabId; readonly previousId: TabId }

/** 最近关闭栈的条目（⌘⇧T 用）。记身份与标题快照，滚动位置这类现场随标签一起没了。 */
export interface ClosedTab {
  readonly kind: TabKind
  readonly targetId: number
  readonly title: string
  /** AI 对话里没发出去的字。它只存在标签上，关掉时不带走就找不回来了；邮件草稿关之前已经存进草稿箱，
   *  文件草稿按文件另存。 */
  readonly draft?: DraftSnapshot
  /** 从哪个主菜单关掉的。 */
  readonly domain: NavDomain
}

/** 最近关闭栈的深度，每个主菜单各算各的。不持久化（重启后 ⌘⇧T 从空开始）—— 跨会话「恢复上次关掉的东西」
 *  本来就由标签集自身的持久化承担。 */
export const CLOSED_STACK_CAP = 10

/** updateTab 可写的字段（id / kind / targetId 是身份，不可改；lastActiveAt 归激活语义管）。 */
export type TabPatch = Partial<
  Pick<
    TabDescriptor,
    'title' | 'locked' | 'draft' | 'drawerOpen' | 'scrollTop' | 'chatSessionId' | 'pinned'
  >
>

export interface TabWorkspaceState {
  /** 所有主菜单的标签放在一起；同一主菜单内的先后就是标签条上的顺序。 */
  readonly tabs: readonly TabDescriptor[]
  readonly domain: NavDomain
  readonly selected: Readonly<Partial<Record<NavDomain, TabId>>>
  /** 每个主菜单的标签上限。 */
  readonly maxTabs: number
  readonly emailOpenInNewTab: boolean
  /** 最近关闭栈，**末尾 = 最近关掉的**。不持久化。关闭与自动淘汰都进栈（被挤掉的也能 ⌘⇧T
   *  找回），原位变身不进（见 replaceActiveTab）。 */
  readonly closedStack: readonly ClosedTab[]

  /** 切到某个主菜单，停在它上次停的那个标签上。 */
  enterDomain(domain: NavDomain): void
  /** 切到某个主菜单，停在它自己的页面上（没有标签高亮）。 */
  showDomainHome(domain: NavDomain): void
  /** 某个主菜单不再停在任何标签上；不切主菜单，标签都留着。 */
  deselect(domain: NavDomain): void
  /** 某个主菜单改停在这个标签上；不切主菜单。 */
  selectInDomain(id: TabId): void
  /** 「浏览」：换掉最近用过的、没保留也没锁定的那个标签，没有才新开。 */
  browseTab(kind: 'email' | 'file', targetId: number, title?: string): ReplaceTabResult
  setEmailOpenInNewTab(value: boolean): void
  /** 开 / 激活一个对象标签，并切到它的主菜单。`title` 省略或空串时不覆盖已有标题（deeplink 这类
   *  拿不到标题的入口先开着，详情加载完再 `updateTab` 补）。
   *  `pin` 只对邮件和文件标签有意义：默认 true（显式打开 = 保留）；「每封新开」偏好的点击传 false，
   *  开出来的标签可被浏览复用与 LRU 淘汰。 */
  openTab(kind: DomainTabKind, targetId: number, title?: string, pin?: boolean): OpenTabResult
  /** 打开搜索页或内置浏览器。缺省归现在所在的主菜单；已经开在别处就挪过来。 */
  openSingleton(kind: SingletonTabKind, title: string, home?: NavDomain): OpenTabResult
  /** 在后台留一个标签：不切主菜单；那个主菜单没停在任何标签上时停到它上面。 */
  keepTab(kind: DomainTabKind, targetId: number, title?: string): OpenTabResult
  /** 事项的上一条 / 下一条、任务页里换一条 —— 在**当前激活的对象标签里原位换目标**，不是每按一次开一个
   *  （连按十次 J 开十个标签会把 LRU 打爆）。三条分支：
   *  - 目标已经开在**别的**标签里 → 只激活它，当前标签原样保留（不关不改）；
   *  - 当前停的不是同类标签、当前标签已锁定、**或当前标签绑着一段对话**（chatSessionId 非空）
   *    → 退回 openTab 语义（开新的）。
   *    🔴 锁定态不原位变身：锁定的含义就是「这里有没完成的工作」，变身会把草稿快照
   *    与抽屉状态一起抹掉 —— 连自动淘汰都不许碰的东西，J 一下更不该碰。
   *    🔴 绑着对话的也不原位变身，但那是**另一个**判据（不是 locked）：聊过不算未保存
   *    现场，它照常参与 LRU 淘汰，只是不该被 J/K 就地吃掉。
   *  - 其余 → 原位变身：id 按新 kind+targetId 重算，title 换，lastActiveAt 刷新，
   *    draft / scrollTop / drawerOpen / locked 一律回默认（新目标没写过任何东西）。
   *  变身掉的旧目标**不进最近关闭栈** —— 否则翻十封邮件就把 ⌘⇧T 的队列灌满，
   *  而「回到上一封」本来就是 K 的事。 */
  replaceActiveTab(kind: DomainTabKind, targetId: number, title?: string): ReplaceTabResult
  /** ⌘⇧T：重开本主菜单最近关掉的那个；人在没有标签的主菜单里时，重开全局最近的一个并切过去。
   *  走 openTab 全套语义，含去重与 LRU。没有可重开的返回 null。
   *  开不成（满且全锁定）时条目**留在栈里**，等用户腾出位置再按一次。 */
  reopenLastClosed(): OpenTabResult | null
  /** draft replace 语义（task 08-20）：保存成功后服务端删旧行、建镜像新行 —— 标签跟着
   *  换锚，否则标签指着已删行（重启后成死标签）。这是**身份延续**不是「关一个开一个」：
   *  title / draft / scrollTop / drawerOpen / locked / lastActiveAt / 标签条位置全保留，
   *  只换 id 与 targetId（TabPatch 有意排除 targetId，换锚走这个独立动作）。
   *  新 targetId 已有同类标签时合并：保留带着会话现场的这一个，移除重复者 ——
   *  重复者**不进最近关闭栈**（合并不是用户关闭，⌘⇧T 捞回一个重复标签毫无意义）。
   *  停在两者任一上时改停到合并后的标签（激活态连续，lastActiveAt 不刷新）。 */
  retargetTab(kind: DomainTabKind, oldTargetId: number, newTargetId: number): void
  /** 停在它上面时由本主菜单里最近用过的接管；一个都不剩就停在主菜单自己的页面。
   *  `reopenable: false` = 那个对象已经不在了，⌘⇧T 不再重开它。 */
  closeTab(id: TabId, options?: { reopenable?: boolean }): void
  /** 对话已经没有标签了（关掉了，或标签满了没留成）：没发出去的字记到最近关闭的那一项上。 */
  stashClosedDraft(kind: 'chat', targetId: number, title: string, draft: DraftSnapshot): void
  /** 拖拽排序：把标签移到本主菜单标签里的第 `toIndex` 个（clamp 到 0..length-1）。**不刷新
   *  lastActiveAt**（重排不是激活，不该动 LRU 淘汰顺位），停在哪个标签也不变。
   *  未知 id / 非有限 index / 落位与原位相同 → no-op（连持久化都不写）。
   *  顺序随既有持久化落盘（hydrate 按存档序恢复 ⇒ 重排跨重启白送）。 */
  reorderTab(id: TabId, toIndex: number): void
  /** 切到这个标签，连同它的主菜单。已经停在它上面时也刷新 lastActiveAt。 */
  activateTab(id: TabId): void
  /** draft / scrollTop / drawerOpen / locked / title 的收敛写入口。
   *  🔴 每次调用都会写一次 localStorage —— scrollTop 这类高频量请消费方自己节流
   *  （建议切走 / 卸载时写一次，别挂在每个 scroll 事件上）。 */
  updateTab(id: TabId, patch: TabPatch): void
  /** 设置「标签」节的上限，clamp 到 4-12。
   *  🔴 调低上限**不追溯**淘汰已开的标签（拖个滑杆就当场关掉几个正在看的东西太粗暴），
   *  只影响后续 openTab —— 下一次开新标签时按新上限一次收敛到位。 */
  setMaxTabs(next: number): void
}

// ── 单调时钟 ────────────────────────────────────────────────────────────────

let lastStamp = 0

function nextStamp(): number {
  const now = Date.now()
  lastStamp = now > lastStamp ? now : lastStamp + 1
  return lastStamp
}

// ── 持久化 ──────────────────────────────────────────────────────────────────

type PersistedSlice = Pick<
  TabWorkspaceState,
  'tabs' | 'domain' | 'selected' | 'maxTabs' | 'emailOpenInNewTab'
>

function clampMaxTabs(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return Math.min(MAX_TABS_MAX, Math.max(MAX_TABS_MIN, Math.round(raw)))
}

function isTabKind(v: unknown): v is TabKind {
  return typeof v === 'string' && TAB_KINDS.includes(v as TabKind)
}

function isNavDomain(v: unknown): v is NavDomain {
  return typeof v === 'string' && Object.hasOwn(NAV_DOMAIN_SET, v)
}

/** AI 对话里写了没发出去的字（形状见 active-chat::saveChatTabDraft）。 */
export function hasUnsentText(draft: DraftSnapshot | undefined): boolean {
  return typeof draft?.text === 'string' && draft.text.trim() !== ''
}

/** 能「保留」的标签。其余的不需要。 */
export function canPin(kind: TabKind): kind is 'email' | 'file' {
  return kind === 'email' || kind === 'file'
}

function parseTab(raw: unknown): TabDescriptor | null {
  if (raw === null || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (!isTabKind(rec.kind)) return null
  const targetId = rec.targetId
  if (typeof targetId !== 'number' || !Number.isInteger(targetId)) return null
  // 搜索与浏览器标签是单例：targetId 只有固定值 0，存档被手改出第二个也不放进来。
  if (isSingletonKind(rec.kind) && targetId !== SINGLETON_TARGET_ID) return null
  const lastActiveAt =
    typeof rec.lastActiveAt === 'number' && Number.isFinite(rec.lastActiveAt) ? rec.lastActiveAt : 0
  const scrollTop =
    typeof rec.scrollTop === 'number' && Number.isFinite(rec.scrollTop) ? rec.scrollTop : 0
  const draft =
    rec.draft !== null && typeof rec.draft === 'object' && !Array.isArray(rec.draft)
      ? (rec.draft as DraftSnapshot)
      : undefined
  // 临时负 id 的 chat 标签 = 还没发过第一条的会话，服务端没有它的行：写了字的留着，空的丢掉。
  if (rec.kind === 'chat' && targetId <= 0 && !hasUnsentText(draft)) return null
  // 会话 id 恒正（负数只是 chat 标签首发前的临时锚，不会被绑到别的标签上）。
  const chatSessionId =
    typeof rec.chatSessionId === 'number' &&
    Number.isInteger(rec.chatSessionId) &&
    rec.chatSessionId > 0
      ? rec.chatSessionId
      : undefined
  return {
    // id 按 kind + targetId 重算而不是照抄存的那份 —— 存的 id 被手改过也不会让去重失效。
    id: tabId(rec.kind, targetId),
    kind: rec.kind,
    targetId,
    title: typeof rec.title === 'string' ? rec.title : '',
    lastActiveAt,
    // 搜索/浏览器单例标签永不 locked —— 存档里被写进 true 也在这里放平。
    locked: rec.locked === true && !isSingletonKind(rec.kind),
    pinned: canPin(rec.kind) && rec.pinned === true,
    drawerOpen: rec.drawerOpen === true,
    scrollTop,
    ...(isSingletonKind(rec.kind) ? { home: isNavDomain(rec.home) ? rec.home : 'mail' } : {}),
    ...(draft === undefined ? {} : { draft }),
    ...(chatSessionId === undefined ? {} : { chatSessionId })
  }
}

function defaults(): PersistedSlice {
  return {
    tabs: [],
    domain: DEFAULT_DOMAIN,
    selected: {},
    maxTabs: MAX_TABS_DEFAULT,
    emailOpenInNewTab: false
  }
}

/** 逐条收下能用的，坏的只丢它自己。同一个对象出现两次时并成一条，草稿在哪条上都留住。 */
function parseTabs(raw: unknown): TabDescriptor[] {
  const byId = new Map<TabId, TabDescriptor>()
  for (const item of Array.isArray(raw) ? raw : []) {
    const tab = parseTab(item)
    if (tab === null) continue
    const kept = byId.get(tab.id)
    if (kept === undefined) byId.set(tab.id, tab)
    else if (
      tab.draft !== undefined &&
      (kept.draft === undefined || tab.lastActiveAt > kept.lastActiveAt)
    ) {
      byId.set(tab.id, { ...kept, draft: tab.draft, locked: kept.locked || tab.locked })
    }
  }
  return [...byId.values()]
}

/** 硬上限兜底：防被手改或被别的版本写进来的存档。挂着草稿的一个都不丢，其余留最近用过的；
 *  顺序仍按存档里的排列。 */
function capTabs(tabs: readonly TabDescriptor[]): TabDescriptor[] {
  const rank = (tab: TabDescriptor): number => (tab.draft === undefined ? 1 : 0)
  const keep = new Set<TabId>()
  for (const domain of new Set(tabs.map(tabDomain))) {
    tabs
      .filter((t) => tabDomain(t) === domain)
      .sort((a, b) => rank(a) - rank(b) || b.lastActiveAt - a.lastActiveAt)
      .forEach((t, i) => {
        if (i < MAX_TABS_MAX || t.draft !== undefined) keep.add(t.id)
      })
  }
  return tabs.filter((t) => keep.has(t.id))
}

/** 停在哪：现行形状照读；旧形状（一个 `active`，不在标签上时是 `mainPage`）按标签归属分到各主菜单，
 *  没有停在上面的主菜单取最近用过的那个。 */
function parsePlace(
  blob: Record<string, unknown>,
  tabs: readonly TabDescriptor[]
): Pick<PersistedSlice, 'domain' | 'selected'> {
  const selected: Partial<Record<NavDomain, TabId>> = {}
  if (isNavDomain(blob.domain)) {
    const raw = blob.selected
    if (raw !== null && typeof raw === 'object') {
      for (const tab of tabs) {
        const domain = tabDomain(tab)
        if ((raw as Record<string, unknown>)[domain] === tab.id) selected[domain] = tab.id
      }
    }
    return { domain: blob.domain, selected }
  }
  const active = tabs.find((t) => t.id === blob.active)
  for (const kind of Object.keys(TAB_KIND_DOMAIN) as DomainTabKind[]) {
    const recent = mostRecent(tabs.filter((t) => t.kind === kind))
    if (recent !== null) selected[TAB_KIND_DOMAIN[kind]] = recent.id
  }
  if (active === undefined) {
    return { domain: isNavDomain(blob.mainPage) ? blob.mainPage : DEFAULT_DOMAIN, selected }
  }
  selected[tabDomain(active)] = active.id
  return { domain: tabDomain(active), selected }
}

function hydrate(): PersistedSlice {
  if (typeof window === 'undefined') return defaults()
  let parsed: unknown
  try {
    const raw = window.localStorage.getItem(KEY)
    if (raw === null || raw === '') return defaults()
    parsed = JSON.parse(raw)
  } catch {
    // 坏 JSON / privacy mode —— 回默认，不要让一份烂存档卡住整个工作区。
    return defaults()
  }
  if (parsed === null || typeof parsed !== 'object') return defaults()
  const blob = parsed as Record<string, unknown>

  const tabs = capTabs(parseTabs(blob.tabs))

  for (const tab of tabs) if (tab.lastActiveAt > lastStamp) lastStamp = tab.lastActiveAt

  return {
    tabs,
    ...parsePlace(blob, tabs),
    emailOpenInNewTab: blob.emailOpenInNewTab === true,
    maxTabs: clampMaxTabs(blob.maxTabs) ?? MAX_TABS_DEFAULT
  }
}

function write(slice: PersistedSlice): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({
        v: SCHEMA_VERSION,
        tabs: slice.tabs,
        domain: slice.domain,
        selected: slice.selected,
        maxTabs: slice.maxTabs,
        emailOpenInNewTab: slice.emailOpenInNewTab
      })
    )
  } catch {
    /* quota / private mode —— 状态留在内存里 */
  }
}

// ── 纯逻辑（可单独测，也让 store 方法读起来是一句话）──────────────────────────

/** 淘汰候选：**非激活、非锁定、未保留（Pin）**里 `lastActiveAt` 最小的那个。没有候选返回 null。 */
function pickEvictable(
  tabs: readonly TabDescriptor[],
  active: TabId | undefined
): TabDescriptor | null {
  let victim: TabDescriptor | null = null
  for (const tab of tabs) {
    if (tab.id === active || tab.locked || tab.pinned === true) continue
    if (victim === null || tab.lastActiveAt < victim.lastActiveAt) victim = tab
  }
  return victim
}

/** 入栈：同一个对象只留一条（关掉两次不该让 ⌘⇧T 在原地按两下），每个主菜单各截到 cap。 */
function pushClosed(
  stack: readonly ClosedTab[],
  tab: Pick<TabDescriptor, 'kind' | 'targetId' | 'title' | 'home' | 'draft'>
): readonly ClosedTab[] {
  const domain = tabDomain(tab)
  const { kind, targetId, title, draft } = tab
  const entry: ClosedTab = {
    kind,
    targetId,
    title,
    domain,
    ...(kind === 'chat' && hasUnsentText(draft) ? { draft } : {})
  }
  const rest = stack.filter((e) => !(e.kind === tab.kind && e.targetId === tab.targetId))
  const mine = rest.filter((e) => e.domain === domain)
  return [...(mine.length < CLOSED_STACK_CAP ? rest : rest.filter((e) => e !== mine[0])), entry]
}

type Selected = TabWorkspaceState['selected']

function withoutSelected(selected: Selected, domain: NavDomain): Selected {
  const next = { ...selected }
  delete next[domain]
  return next
}

/** 停到某个主菜单自己的页面上。没有标签的主菜单不留看不见的标签：它那个单例随之收掉。 */
function clearSelection(
  state: Pick<TabWorkspaceState, 'tabs' | 'selected'>,
  domain: NavDomain
): Pick<TabWorkspaceState, 'tabs' | 'selected'> {
  return {
    tabs: isTabbedDomain(domain) ? state.tabs : state.tabs.filter((t) => tabDomain(t) !== domain),
    selected: withoutSelected(state.selected, domain)
  }
}

/** 从某个主菜单拿走一个标签；正停在它上面时由最近用过的接管。 */
function takeOut(
  state: Pick<TabWorkspaceState, 'tabs' | 'selected'>,
  tab: TabDescriptor
): Pick<TabWorkspaceState, 'tabs' | 'selected'> {
  const domain = tabDomain(tab)
  const tabs = state.tabs.filter((t) => t.id !== tab.id)
  if (state.selected[domain] !== tab.id) return { tabs, selected: state.selected }
  const heir = mostRecent(tabs.filter((t) => tabDomain(t) === domain))
  if (heir === null) return { tabs, selected: withoutSelected(state.selected, domain) }
  // 接管者当场成为被看的那个。
  const stamp = nextStamp()
  return {
    tabs: tabs.map((t) => (t.id === heir.id ? { ...t, lastActiveAt: stamp } : t)),
    selected: { ...state.selected, [domain]: heir.id }
  }
}

function mostRecent(tabs: readonly TabDescriptor[]): TabDescriptor | null {
  let best: TabDescriptor | null = null
  for (const tab of tabs) {
    if (best === null || tab.lastActiveAt > best.lastActiveAt) best = tab
  }
  return best
}

// ── store ───────────────────────────────────────────────────────────────────

export const useTabWorkspace = create<TabWorkspaceState>((set, get) => {
  const commit = (patch: Partial<TabWorkspaceState>): void => {
    set(patch)
    write(get())
  }

  /** 开标签的公共部分。`go` = 停到它上面并切过去；否则只留在后台（见 keepTab）。 */
  const open = (
    seed: Pick<TabDescriptor, 'kind' | 'targetId' | 'home'>,
    title: string | undefined,
    { pin, go }: { pin: boolean; go: boolean }
  ): OpenTabResult => {
    const state = get()
    const { kind, targetId } = seed
    const id = tabId(kind, targetId)
    const domain = tabDomain(seed)
    const stamp = nextStamp()
    const place = (selected: Selected): Pick<TabWorkspaceState, 'domain' | 'selected'> => ({
      domain: go ? domain : state.domain,
      selected: go || selected[domain] === undefined ? { ...selected, [domain]: id } : selected
    })

    const existing = state.tabs.find((t) => t.id === id)
    if (existing !== undefined && tabDomain(existing) === domain) {
      commit({
        tabs: state.tabs.map((t) =>
          t.id === id
            ? {
                ...t,
                lastActiveAt: stamp,
                ...(canPin(kind) && pin ? { pinned: true } : {}),
                title: title !== undefined && title !== '' ? title : t.title
              }
            : t
        ),
        ...place(state.selected)
      })
      return { outcome: 'activated', id }
    }

    // 先在副本上算，成功了才 commit —— 「淘汰几个之后发现还是开不了」时不能把
    // 已经算出来的淘汰落地（那会变成「什么也没开，还关了几个」）。
    const base = existing === undefined ? state : takeOut(state, existing)
    let group = base.tabs.filter((t) => tabDomain(t) === domain)
    const victims: TabDescriptor[] = []
    while (group.length >= state.maxTabs) {
      const victim = pickEvictable(group, base.selected[domain])
      if (victim === null) return { outcome: 'rejected', reason: 'all-locked' }
      victims.push(victim)
      group = group.filter((t) => t.id !== victim.id)
    }

    // 关掉时带走的字，不管从哪里重新打开都放回去。
    const draft = state.closedStack.find((e) => e.kind === kind && e.targetId === targetId)?.draft
    const tab: TabDescriptor = {
      ...seed,
      id,
      title: title ?? '',
      lastActiveAt: stamp,
      locked: draft !== undefined,
      pinned: canPin(kind) && pin,
      drawerOpen: false,
      scrollTop: 0,
      ...(draft === undefined ? {} : { draft })
    }
    // 被挤掉的也进最近关闭栈 —— 用户没主动关它，⌘⇧T 得能捞回来。
    let closedStack = state.closedStack
    for (const victim of victims) closedStack = pushClosed(closedStack, victim)
    commit({
      tabs: [...base.tabs.filter((t) => !victims.includes(t)), tab],
      ...place(base.selected),
      closedStack
    })
    return {
      outcome: 'opened',
      id,
      evicted: victims.map((v) => ({ id: v.id, title: v.title }))
    }
  }

  /** 把 `from` 原位换成新目标，标签条位置不变，并停到它上面。 */
  const swap = (
    from: TabDescriptor,
    kind: DomainTabKind,
    targetId: number,
    title: string | undefined
  ): ReplaceTabResult => {
    const state = get()
    const id = tabId(kind, targetId)
    const domain = TAB_KIND_DOMAIN[kind]
    const next: TabDescriptor = {
      id,
      kind,
      targetId,
      title: title ?? '',
      lastActiveAt: nextStamp(),
      locked: false,
      pinned: false,
      drawerOpen: false,
      scrollTop: 0
    }
    commit({
      tabs: state.tabs.map((t) => (t.id === from.id ? next : t)),
      domain,
      selected: { ...state.selected, [domain]: id }
    })
    return { outcome: 'replaced', id, previousId: from.id }
  }

  return {
    ...hydrate(),
    closedStack: [],

    enterDomain(domain) {
      if (get().domain !== domain) commit({ domain })
    },

    showDomainHome(domain) {
      const state = get()
      if (state.domain === domain && state.selected[domain] === undefined) return
      commit({ domain, ...clearSelection(state, domain) })
    },

    deselect(domain) {
      const state = get()
      if (state.selected[domain] !== undefined) commit(clearSelection(state, domain))
    },

    selectInDomain(id) {
      const state = get()
      const tab = state.tabs.find((t) => t.id === id)
      if (tab === undefined || state.selected[tabDomain(tab)] === id) return
      const stamp = nextStamp()
      commit({
        tabs: state.tabs.map((t) => (t.id === id ? { ...t, lastActiveAt: stamp } : t)),
        selected: { ...state.selected, [tabDomain(tab)]: id }
      })
    },

    setEmailOpenInNewTab(value) {
      commit({ emailOpenInNewTab: value })
    },

    browseTab(kind, targetId, title) {
      const state = get()
      const id = tabId(kind, targetId)
      if (state.tabs.some((tab) => tab.id === id))
        return state.openTab(kind, targetId, title, false)
      const candidate = mostRecent(
        state.tabs.filter(
          (tab) =>
            tab.kind === kind &&
            tab.pinned !== true &&
            !tab.locked &&
            tab.chatSessionId === undefined
        )
      )
      return candidate === null
        ? state.openTab(kind, targetId, title, false)
        : swap(candidate, kind, targetId, title)
    },

    openTab: (kind, targetId, title, pin = true) =>
      open({ kind, targetId }, title, { pin, go: true }),

    openSingleton: (kind, title, home = get().domain) =>
      open({ kind, targetId: SINGLETON_TARGET_ID, home }, title, { pin: false, go: true }),

    keepTab: (kind, targetId, title) => open({ kind, targetId }, title, { pin: false, go: false }),

    replaceActiveTab(kind, targetId, title) {
      if (canPin(kind)) return get().browseTab(kind, targetId, title)
      const state = get()
      const current = selectActiveTab(state)
      // 停的不是同类标签 / 当前标签锁定 / 当前标签绑着一段对话 / 目标已经开在别处 —— 四种都退回
      // openTab：它已经把「去重只激活」「满了先淘汰」「全锁定就拒绝」都算全了。
      //
      // 🔴 「绑着对话」这条只挡原位变身，不进 locked（locked 是「关掉就没了的未保存现场」，
      // 聊天在服务端留着，不是）。挡 replace 比挡 LRU 更要紧：LRU 淘汰的是**别的**标签、
      // 且被挤掉的进最近关闭栈（⌘⇧T 捞得回），而原位变身吃掉的是**当前这个**、还
      // 有意不 pushClosed —— 在抽屉里聊完这条再顺手换一条，那段对话的落脚标签当场没了且撤不回。
      if (
        current === null ||
        current.kind !== kind ||
        current.locked ||
        current.chatSessionId !== undefined ||
        state.tabs.some((t) => t.id === tabId(kind, targetId))
      ) {
        return state.openTab(kind, targetId, title)
      }
      return swap(current, kind, targetId, title)
    },

    reopenLastClosed() {
      const entry = selectReopenable(get())
      if (entry === null) return null
      const { kind, targetId, title, domain } = entry
      const result = isSingletonKind(kind)
        ? get().openSingleton(kind, title, domain)
        : get().openTab(kind, targetId, title)
      if (result.outcome === 'rejected') return result
      // 按引用摘除而不是再弹一次栈顶 —— openTab 可能顺带淘汰了别的标签并压了新顶。
      commit({ closedStack: get().closedStack.filter((e) => e !== entry) })
      return result
    },

    retargetTab(kind, oldTargetId, newTargetId) {
      if (oldTargetId === newTargetId) return
      const state = get()
      const oldId = tabId(kind, oldTargetId)
      const source = state.tabs.find((t) => t.id === oldId)
      const newId = tabId(kind, newTargetId)
      if (source === undefined) {
        // 标签在保存返回之前就关了（关闭不等保存）：最近关闭栈里那一项换到新行，
        // 重新打开时才不会指着已经删掉的旧草稿。
        const wasClosed = (t: ClosedTab): boolean => t.kind === kind && t.targetId === oldTargetId
        if (!state.closedStack.some(wasClosed)) return
        commit({
          closedStack: state.closedStack.map((t) =>
            wasClosed(t) ? { ...t, targetId: newTargetId } : t
          )
        })
        return
      }
      const moved: TabDescriptor = { ...source, id: newId, targetId: newTargetId }
      // 先移除已存在的重复者（合并），再原位替换 —— 标签条位置跟着源标签走。
      const tabs = state.tabs.filter((t) => t.id !== newId).map((t) => (t.id === oldId ? moved : t))
      const domain = TAB_KIND_DOMAIN[kind]
      const at = state.selected[domain]
      commit({
        tabs,
        ...(at === oldId || at === newId
          ? { selected: { ...state.selected, [domain]: newId } }
          : {})
      })
    },

    closeTab(id, { reopenable = true } = {}) {
      const state = get()
      const closing = state.tabs.find((t) => t.id === id)
      if (closing === undefined) return
      commit({
        ...takeOut(state, closing),
        ...(reopenable ? { closedStack: pushClosed(state.closedStack, closing) } : {})
      })
    },

    stashClosedDraft(kind, targetId, title, draft) {
      const { closedStack } = get()
      const same = (e: ClosedTab): boolean => e.kind === kind && e.targetId === targetId
      commit({
        closedStack: closedStack.some(same)
          ? closedStack.map((e) => (same(e) ? { ...e, draft } : e))
          : pushClosed(closedStack, { kind, targetId, title, draft })
      })
    },

    reorderTab(id, toIndex) {
      const state = get()
      const moving = state.tabs.find((t) => t.id === id)
      if (moving === undefined || !Number.isFinite(toIndex)) return
      const inGroup = (t: TabDescriptor): boolean => tabDomain(t) === tabDomain(moving)
      const group = state.tabs.filter(inGroup)
      const to = Math.min(group.length - 1, Math.max(0, Math.trunc(toIndex)))
      if (group[to] === moving) return
      const next = group.filter((t) => t !== moving)
      next.splice(to, 0, moving)
      commit({ tabs: state.tabs.map((t) => (inGroup(t) ? next.shift()! : t)) })
    },

    activateTab(id) {
      const state = get()
      const tab = state.tabs.find((t) => t.id === id)
      if (tab === undefined) return
      const domain = tabDomain(tab)
      const stamp = nextStamp()
      commit({
        tabs: state.tabs.map((t) => (t.id === id ? { ...t, lastActiveAt: stamp } : t)),
        domain,
        selected: { ...state.selected, [domain]: id }
      })
    },

    updateTab(id, patch) {
      const state = get()
      const target = state.tabs.find((t) => t.id === id)
      if (target === undefined) return
      // 搜索与浏览器标签永不 locked —— 锁定写入丢弃，其余字段照常。
      const applied =
        isSingletonKind(target.kind) && patch.locked === true ? { ...patch, locked: false } : patch
      commit({ tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...applied } : t)) })
    },

    setMaxTabs(next) {
      const clamped = clampMaxTabs(next)
      if (clamped === null || clamped === get().maxTabs) return
      commit({ maxTabs: clamped })
    }
  }
})

// ── 选择器（消费方直接用，别各自再手写一遍）────────────────────────────────

type Slice = Pick<TabWorkspaceState, 'tabs' | 'domain' | 'selected'>

/** 现在停在哪个标签上；null = 停在主菜单自己的页面。 */
export function selectActiveId(state: Slice): TabId | null {
  return state.selected[state.domain] ?? null
}

/** 某个主菜单停在哪个标签上，不管现在是不是在它里面。 */
export function selectedTabIn(
  state: Pick<TabWorkspaceState, 'tabs' | 'selected'>,
  domain: NavDomain
): TabDescriptor | null {
  const id = state.selected[domain]
  return state.tabs.find((t) => t.id === id) ?? null
}

export function selectActiveTab(state: Slice): TabDescriptor | null {
  return selectedTabIn(state, state.domain)
}

/** 某个主菜单自己的标签，按标签条上的顺序。 */
export function tabsInDomain(
  tabs: readonly TabDescriptor[],
  domain: NavDomain
): readonly TabDescriptor[] {
  return tabs.filter((t) => tabDomain(t) === domain)
}

/** 现在停的标签是这一类时给它的 targetId；停在主菜单自己的页面、另一类标签或别的主菜单时是 null。 */
export function selectActiveTargetId(state: Slice, kind: TabKind): number | null {
  const tab = selectActiveTab(state)
  return tab !== null && tab.kind === kind ? tab.targetId : null
}

/** ⌘⇧T 会重开哪一个。 */
export function selectReopenable(
  state: Pick<TabWorkspaceState, 'domain' | 'closedStack'>
): ClosedTab | null {
  return (
    (isTabbedDomain(state.domain)
      ? state.closedStack.findLast((e) => e.domain === state.domain)
      : state.closedStack.at(-1)) ?? null
  )
}

/** 现在该显示哪个页面：某个主菜单，或两个单例各自的页面。 */
export type RouteTarget = NavDomain | SingletonTabKind

export function selectRouteTarget(state: Slice): RouteTarget {
  const kind = selectActiveTab(state)?.kind
  return kind !== undefined && isSingletonKind(kind) ? kind : state.domain
}

/** 「问 AI」/ dock 的锚对象标签：停在邮件或事项标签上时给它；其余 → null（chat 标签本身就是
 *  一场对话，不叠 dock 也不绑 dock 会话）。Teams 没有标签，它的锚是页内选中的会话，见
 *  assistant/modal/dockAnchor。 */
export function selectDockAnchorTab(state: Slice): TabDescriptor | null {
  const tab = selectActiveTab(state)
  return tab !== null && (tab.kind === 'email' || tab.kind === 'matter') ? tab : null
}
