// 团队页的「直接打开某个成员」直达通道：两种目标 —— 打开它的**配置**（通讯录 agent 面 v2
// 的「去配置」）或打开它**记录档里的某一条**（执行终态通知、「查看执行记录」、待批准的运行）。
//
// 逐字镜像 `components/contacts/navigation.ts` / `components/matters/navigation.ts` 的
// store-intent 形状：调用方先在 store 里点名目标 agent id（记录直达再多点名一个 session
// id 或记录 key），再 `navigate('/agents')`，`TeamWorkspace` 消费即清（effect 里选中该成员并落对应
// 档 + clear）。
//
// 🔴 有意**不**走 `?open=` 搜索参数：`/agents` 路由的 `validateSearch` 是多 session 共用的
// 文件，加一个键要动那份 schema 与它下面所有 `navigate({to:'/agents'})` 调用点；而本仓对
// 「跨页打开某个东西」这件事早有 store-intent 先例（两处），跟随先例的 diff 更小。
//
// 目标 agent 不在（老库没播种那行）时消费方什么都不做 —— 只清 intent，页面照常停在
// 团队页，不跳进一个指向不存在配置的空白页。

import type { useNavigate } from '@tanstack/react-router'
import { create } from 'zustand'

import type { CustomAgentTriggerV2Entry } from '@shared/api/types'

/** 从别处带着内容来新建（如从邮件线程建跟进 Agent）。key 区分草稿：同一条线程再来一次，
 *  接着上次没保存的写。 */
export interface AgentCreatePrefill {
  key: string
  title: string
  trigger: CustomAgentTriggerV2Entry
}

/** 从邮件线程建跟进 Agent：只命中这一条线程的触发条件，默认开着（用户主动添加的条件）。 */
export function threadFollowupPrefill(threadKey: string, title: string): AgentCreatePrefill {
  return {
    key: `thread:${threadKey}`,
    title,
    trigger: { kind: 'email_filter', enabled: true, thread_ids: [threadKey] }
  }
}

/** 记录 key 的特殊值：等待批准时间最长的那次运行。调用方只知道有几条，不知道是哪一条。 */
export const EARLIEST_PENDING_RECORD = 'pending'

interface AgentsNavigationState {
  /** 待打开的 agent 行 id；null = 没有待办意图。 */
  targetAgentId: string | null
  /** 待选中的那条记录的会话 id；null = 只打开配置档（原有的「去配置」直达）。 */
  targetRecordSessionId: number | null
  /** 待选中的那条记录的 key（`run:{jobId}` 等，见 teamTimeline，或 EARLIEST_PENDING_RECORD）。
   *  刚入队的运行还没有会话，只能按 key 找。 */
  targetRecordKey: string | null
  /** 打开「新建 Agent」。 */
  createRequested: boolean
  /** 新建时预填的内容；null = 空白新建。 */
  createPrefill: AgentCreatePrefill | null
  openConfig(agentId: string): void
  openRecord(agentId: string, sessionId: number): void
  openRecordKey(agentId: string, recordKey: string): void
  openCreate(prefill?: AgentCreatePrefill): void
  clear(): void
}

const NO_TARGET = {
  targetAgentId: null,
  targetRecordSessionId: null,
  targetRecordKey: null,
  createRequested: false,
  createPrefill: null
}

export const useAgentsNavigation = create<AgentsNavigationState>((set) => ({
  ...NO_TARGET,
  // 显式清另外几种目标：它们共用同一个 targetAgentId，上一次的记录目标留着会让
  // 「去配置」落到记录档。
  openConfig: (targetAgentId) => set({ ...NO_TARGET, targetAgentId }),
  openRecord: (targetAgentId, targetRecordSessionId) =>
    set({ ...NO_TARGET, targetAgentId, targetRecordSessionId }),
  openRecordKey: (targetAgentId, targetRecordKey) =>
    set({ ...NO_TARGET, targetAgentId, targetRecordKey }),
  openCreate: (prefill) =>
    set({ ...NO_TARGET, createRequested: true, createPrefill: prefill ?? null }),
  clear: () => set(NO_TARGET)
}))

/** 打开设置后要定位的字段。单独一份：团队页在设置页挂上之前就会 clear() 上面那份，
 *  这一份由设置页自己读到后清掉。 */
interface AgentSettingsFieldIntent {
  agentId: string
  /** 'trigger' = 加一条触发条件并聚焦触发区。 */
  field: 'maxRunsPerDay' | 'maxRunSeconds' | 'trigger'
}

export const useAgentSettingsFieldIntent = create<{
  intent: AgentSettingsFieldIntent | null
  set(intent: AgentSettingsFieldIntent | null): void
}>((set) => ({
  intent: null,
  set: (intent) => set({ intent })
}))

/** 打开团队页里某个 Agent 的设置。 */
export function navigateToAgentSettings(
  navigate: ReturnType<typeof useNavigate>,
  agentId: string
): void {
  useAgentsNavigation.getState().openConfig(agentId)
  void navigate({ to: '/agents' })
}

/** 打开某个 Agent 的设置，并定位到其中一项。 */
export function navigateToAgentSettingsField(
  navigate: ReturnType<typeof useNavigate>,
  agentId: string,
  field: AgentSettingsFieldIntent['field']
): void {
  useAgentSettingsFieldIntent.getState().set({ agentId, field })
  useAgentsNavigation.getState().openConfig(agentId)
  void navigate({ to: '/agents' })
}

/** 记录直达的三段动作（点名成员 + 点名记录 + 进 `/agents`）的单源；体例同
 *  `groups/navigation.ts::navigateToGroupSession`：只引 router 的类型，实例由调用方传入。 */
export function navigateToTeamRecord(
  navigate: ReturnType<typeof useNavigate>,
  agentId: string,
  sessionId: number
): void {
  useAgentsNavigation.getState().openRecord(agentId, sessionId)
  void navigate({ to: '/agents' })
}

/** 同上，按记录 key 点名。 */
export function navigateToTeamRecordKey(
  navigate: ReturnType<typeof useNavigate>,
  agentId: string,
  recordKey: string
): void {
  useAgentsNavigation.getState().openRecordKey(agentId, recordKey)
  void navigate({ to: '/agents' })
}
