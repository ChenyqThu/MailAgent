// L4 群聊 — 群聊域（`/groups`）的整个工作区：三栏壳（清单列 ｜ 群聊视图 ｜ 群详情面）。
//
// 数据源：`GET /chat/sessions/all?origin=group`（GroupsLayout 注入 items + invalidate —— 列表数据
// 归 layout 管，与 AI Chat 侧同构）。serve-api 对 origin='group' 放宽了「有消息才出现」的判据，
// 零消息新群建好即在列表里；draftSession 只兜住「建群成功 → 列表 refetch 到达」之间那一拍。
// 成员候选 = 主 Agent + 团队页可对话成员（deriveTeamMembers canChat 判据，排除预处理/项目
// 周报/搜索三位），上限 MAX_GROUP_MEMBERS —— serve-api /sessions/new 同判据兜底校验，两侧
// 共读 ai-gateway/groupFloors.ts（TS 单源）与 src/chat/group_limits.py（Python 单源），
// 闸 tests/config/test_group_constants_parity.py。
//
// 🔴 主 Agent 用保留 id `MAIN_AGENT_MEMBER_ID` 入名单，名字与头像来自 assistant identity
// （它没有 report_agent 行）。事项跟进同理用 `MATTER_FOLLOWUP_MEMBER_ID`，名字取界面文案
// （groupFloors 的中文常量是 gateway 给模型看的成员身份）。serve-api 的成员校验对这两个 id 短路
// 放行，gateway 侧由 resolveGroupSession 合成成员事实 —— renderer 这一侧只负责让它们出现在候选与
// memberMeta 里。
//
// 本组件持有三件跨栏状态：
//   ① 详情面开合 —— 落 `useGroupsView.detailsOpenBySession`，**按群记忆**（右栏是常驻面，
//      切回某个群应该还是离开时那副样子）。
//   ② 话题面（T3）—— 落 `useGroupsView.activeThreadBySession`，同样按群记忆。🔴 与详情面**互斥**
//      且互斥在这里执行（store 只存两件事实）：右栏的归属按「话题面优先」派生 —— 有话题就画话题面，
//      详情面只在没话题时才算开；点详情钮先收话题，开话题先收详情。通知直达
//      （`navigateToGroupThread`）只点名话题不碰详情键，派生规则保证它照样顶掉详情面。
//   ③ `useGroupLiveMap(labsOn)` —— 列表级在场态的**唯一订阅点**：一次订阅下发给清单列的脉冲，
//      同时作为群聊视图的初值（每行各订阅一次 = 行数倍的 IPC 监听）。
//
// 🔴 群聊是桌面-only（发言链路走本地 gateway；groupChatClient 在 web 上恒 E_UNSUPPORTED）。

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Users } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'

import type { ChatSession, ChatSessionListItem, ReportAgentConfig } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useLabsFlags } from '@shared/hooks/useLabsFlags'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { pickNeighbor } from '@shared/hooks/useListContinuity'
import { deferCommit, isDeferredHidden, useDeferredHidden } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import type { ListStatus } from '@shared/lib/listStatus'
import { EASE_OUT } from '@shared/lib/motion-tokens'
import { qk } from '@shared/lib/queryKeys'
import { isGroupRowUnread } from '@shared/lib/groupUnread'
import { discardGroupRounds, useSendingGroupIds } from '@shared/state/group-local-runs'
import { GROUP_SESSION_HIDE_SCOPE, useGroupsView } from '@shared/state/groups-view'
import { Drawer } from '@shared/components/ui/drawer'

import { resolveAiGatewayBaseUrl } from '@shared/assistant/runtime/flags'

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'

import { useReportConfig } from '../hooks'
import { OFFICIAL_ASSISTANT_AVATAR } from '../agentAvatarIdentity'
import { deriveTeamMembers } from '../team/teamMembers'
import { GroupChatView } from './GroupChatView'
import { GroupList } from './GroupList'
import { GroupDetailsPane } from './GroupDetailsPane'
import { GroupThreadPane } from './GroupThreadPane'
import { NewGroupDialog } from './NewGroupDialog'
import { useGroupLiveMap } from './useGroupTurnEvents'
import { parseMembersJson, type GroupCandidate, type GroupMemberMeta } from './members'
import type { GroupRowItem } from './GroupRow'

import { MAIN_AGENT_MEMBER_ID, MATTER_FOLLOWUP_MEMBER_ID } from '../../../../ai-gateway/groupFloors'
import { HoverTip } from '@shared/components/ui/HoverTip'

/** 详情面 / 话题面宽度（右栏；窄屏改 Drawer）。 */
const DETAILS_WIDTH = 300
const PANE_TOGGLE_S = 0.2
const PANE_SWAP_S = 0.15

/** 团队清单 → 可入群的 agent 行（canChat 且是真 agent 行；主 Agent 另行拼在最前）。 */
function chatCapableMembers(agents: readonly ReportAgentConfig[]): GroupCandidate[] {
  return (
    deriveTeamMembers(agents)
      .filter((m) => m.canChat && m.ref.kind === 'agent' && m.cfg != null)
      // 存量行可能占着保留 id（serve-api 只在启动时告警，不动数据）。它在下游已经不可寻址
      // ——gateway 把这个 id 解析成主 Agent / 事项跟进 —— 再列一遍就是同一 key 的两行。
      .filter((m) => m.cfg?.id !== MAIN_AGENT_MEMBER_ID && m.cfg?.id !== MATTER_FOLLOWUP_MEMBER_ID)
      .map((m) => {
        const cfg = m.cfg as ReportAgentConfig
        return {
          id: cfg.id,
          title: cfg.title?.trim() || cfg.id,
          avatar: cfg.avatar ?? null,
          model: cfg.model ?? null
        }
      })
  )
}

export function GroupChatWorkspace({
  items,
  status,
  error,
  onRetry,
  invalidate,
  narrow,
  navHidden = false
}: {
  items: ChatSessionListItem[]
  /** 群清单的读取状态（`listStatusOf`）。 */
  status: ListStatus
  error?: unknown
  onRetry: () => void
  invalidate: () => void
  narrow: boolean
  /** 09-01 侧栏批：群聊二级栏折叠时整列隐藏（与 AgentThreadList.navHidden 同语义，
   *  由 GroupsLayout 按 useDomainCollapsed('groups') 注入）；窄窗单栏形态下无意义。 */
  navHidden?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()
  const { agents } = useReportConfig()
  const identity = useAssistantIdentity()
  const mainTitle = identity.name?.trim() || t('chat.title')
  const followupTitle = t('team.matterFollowup.title')
  // 未配置头像 → 官方形象（与团队页 / 设置页主 Agent 卡同一条回落，不走 id 派生）。
  const mainAvatar = identity.avatar ?? OFFICIAL_ASSISTANT_AVATAR
  const activeId = useGroupsView((s) => s.activeGroupSessionId)
  const setActiveId = useGroupsView((s) => s.setActiveGroupSessionId)
  const detailsOpenBySession = useGroupsView((s) => s.detailsOpenBySession)
  const setDetailsOpen = useGroupsView((s) => s.setDetailsOpen)
  const activeThreadBySession = useGroupsView((s) => s.activeThreadBySession)
  const setActiveThread = useGroupsView((s) => s.setActiveThread)
  const [dialogOpen, setDialogOpen] = useState(false)
  // 刚建好、列表还没 refetch 到的群，本地持有一拍。
  const [draftSession, setDraftSession] = useState<ChatSession | null>(null)
  const [mobileDetail, setMobileDetail] = useState(false)
  const sendingGroupIds = useSendingGroupIds()
  const { groupAgents: labsOn } = useLabsFlags()
  // 列表级在场态：整个工作区订阅一次（labs off → 空 Map 且不订阅）。
  const liveBySession = useGroupLiveMap(labsOn)
  // 拿不到本地 gateway（web 构建 / 端口未注入）→ 建出来的群一句话都发不了，禁用入口。
  // 🔴 判据是**真值**不是 `!= null`：web 构建下 resolveAiGatewayBaseUrl 返回空串（同源代理
  // 语义），而群聊链路把空串当「没有 gateway」（groupChatClient 的 `if (!baseUrl)` 抛
  // E_UNSUPPORTED）—— 用 `!= null` 会在 web 上放行建群，正好漏掉要堵的那个洞。
  const canCreate = useMemo(() => Boolean(resolveAiGatewayBaseUrl()), [])

  // agentId → 展示元数据（名字/头像），群列表行与群聊视图共用。
  const memberMeta = useMemo(() => {
    const map = new Map<string, GroupMemberMeta>()
    for (const cfg of agents) {
      map.set(cfg.id, { title: cfg.title?.trim() || cfg.id, avatar: cfg.avatar ?? null })
    }
    // 保留 id 最后写：万一库里真有一行 id 叫 `main`（serve-api 已拒收 + 启动扫存量），
    // 展示面也以主 Agent 身份为准，不让它被顶替。
    map.set(MAIN_AGENT_MEMBER_ID, { title: mainTitle, avatar: mainAvatar })
    // 头像留空 = 按 id 派生，与团队页事项跟进成员同一张脸（种子同是这个 id）。
    map.set(MATTER_FOLLOWUP_MEMBER_ID, { title: followupTitle, avatar: null })
    return map
  }, [agents, mainTitle, mainAvatar, followupTitle])

  // 可入群成员：建群对话框与详情面「加人」共用一份（每处各算一次会给两个组件各发一个新数组）。
  // 主 Agent → 事项跟进 → 其余，与团队页清单同序（那里也是「主 Agent → 内置 → 自定义」）。
  const candidates = useMemo<GroupCandidate[]>(
    () => [
      { id: MAIN_AGENT_MEMBER_ID, title: mainTitle, avatar: mainAvatar, model: null },
      {
        id: MATTER_FOLLOWUP_MEMBER_ID,
        title: followupTitle,
        avatar: null,
        model: null
      },
      ...chatCapableMembers(agents)
    ],
    [agents, mainTitle, mainAvatar, followupTitle]
  )

  // 撤销窗口里待删除的群先不显示。只靠改缓存不够：窗口内任何一次重拉都会让它重新出现。
  const hiddenGroups = useDeferredHidden(GROUP_SESSION_HIDE_SCOPE)
  const shownItems = useMemo(
    () => (hiddenGroups.size === 0 ? items : items.filter((s) => !hiddenGroups.has(String(s.id)))),
    [items, hiddenGroups]
  )
  const shownDraft =
    draftSession != null && !hiddenGroups.has(String(draftSession.id)) ? draftSession : null
  const rows: GroupRowItem[] = useMemo(
    () =>
      shownDraft != null && !shownItems.some((s) => s.id === shownDraft.id)
        ? [shownDraft, ...shownItems]
        : shownItems,
    [shownDraft, shownItems]
  )

  const listed = activeId != null ? (shownItems.find((s) => s.id === activeId) ?? null) : null
  const activeSession: ChatSession | null =
    listed ?? (shownDraft != null && shownDraft.id === activeId ? shownDraft : null)
  // 右栏归属：话题面优先；详情面只在没话题时才算开（互斥的派生一半，写侧另一半见下面两个动作）。
  const activeThreadId = activeId != null ? (activeThreadBySession[activeId] ?? null) : null
  const detailsOpen =
    activeThreadId == null && activeId != null && detailsOpenBySession[activeId] === true
  const openThread = (groupId: number, threadId: number): void => {
    setActiveThread(groupId, threadId)
    setDetailsOpen(groupId, false)
  }
  const toggleDetails = (groupId: number): void => {
    if (!detailsOpen) setActiveThread(groupId, null)
    setDetailsOpen(groupId, !detailsOpen)
  }

  const select = (id: number): void => {
    setActiveId(id)
    if (narrow) setMobileDetail(true)
  }

  const setDraftTitle = (id: number, title: string | null): void =>
    setDraftSession((prev) => (prev != null && prev.id === id ? { ...prev, title } : prev))
  const { mutate: writeTitle } = useOptimisticMutation({
    mutationFn: ({ id, title }: { id: number; title: string; before: string | null }) =>
      mailApi.chat.updateSessionTitle(id, title),
    optimistic: ({ id, title }) => [
      patchCache<ChatSessionListItem[]>(
        qk.chat.groupOriginSessions(),
        (list) => list.map((row) => (row.id === id ? { ...row, title } : row)),
        { exact: true }
      )
    ],
    errorTitle: t('groupChat.renameFailed'),
    onSuccess: invalidate,
    onError: (_err, { id, before }) => setDraftTitle(id, before)
  })
  const rename = (id: number, title: string): void => {
    const before = rows.find((row) => row.id === id)?.title ?? null
    setDraftTitle(id, title)
    writeTitle({ id, title, before })
  }

  // 服务端删除会连带清空消息、没有反向接口 → 延迟提交：撤销窗口结束才真正发请求。
  const remove = (id: number): void => {
    // 详情面收起动画期间旧按钮还点得到：同一个群再排一次删除，到期会收到 404，报一条假的「没删掉」。
    if (isDeferredHidden(GROUP_SESSION_HIDE_SCOPE, id)) return
    const title = rows.find((row) => row.id === id)?.title ?? t('groupChat.defaultTitle')
    const ids = rows.map((row) => row.id)
    // 正在看的群被删：落到相邻的群（先往下找），没有就回到未选中。
    const landing =
      activeId === id
        ? pickNeighbor(
            ids,
            ids.filter((x) => x !== id),
            id
          )
        : null
    if (activeId === id) {
      setActiveId(landing)
      if (narrow) setMobileDetail(false)
    }
    deferCommit({
      title: t('groupChat.deleted', { name: title }),
      hide: { scope: GROUP_SESSION_HIDE_SCOPE, ids: [id] },
      commit: async () => {
        await mailApi.chat.deleteSession(id)
        discardGroupRounds(id)
        setDraftSession((prev) => (prev != null && prev.id === id ? null : prev))
        // 等列表重拉完再放开隐藏，否则旧缓存里的那一行会闪回来一下。
        await qc.invalidateQueries({ queryKey: qk.chat.groupOriginSessions() })
      },
      undo: () => {
        // 撤销前用户已经自己换了群，就不把人拽回来。
        if (activeId === id && useGroupsView.getState().activeGroupSessionId === landing) {
          setActiveId(id)
        }
      },
      onError: (error) => toastFailure({ title: t('groupChat.deleteFailed'), error, t })
    })
  }

  const list = (
    <GroupList
      items={rows}
      // 列表没读到，但刚建好的群在手里：照常显示它。
      status={rows.length > 0 ? 'ready' : status}
      error={error}
      onRetry={onRetry}
      memberMeta={memberMeta}
      activeId={activeId}
      liveBySession={liveBySession}
      sendingGroupIds={sendingGroupIds}
      canCreate={canCreate}
      unreadOf={(item) => isGroupRowUnread(item)}
      narrow={narrow}
      navHidden={navHidden}
      onSelect={select}
      onNew={() => setDialogOpen(true)}
      onRename={rename}
      onDelete={remove}
    />
  )

  const detail = activeSession ? (
    <GroupChatView
      key={activeSession.id}
      session={activeSession}
      memberMeta={memberMeta}
      detailsOpen={detailsOpen}
      onToggleDetails={() => toggleDetails(activeSession.id)}
      initialLive={liveBySession.get(activeSession.id) ?? null}
      activeThreadId={activeThreadId}
      onOpenThread={(threadId) => openThread(activeSession.id, threadId)}
    />
  ) : (
    <div className="grid flex-1 place-items-center text-meta text-ink-fg-3">
      <div className="flex flex-col items-center gap-2">
        <Users size={20} strokeWidth={1.5} />
        <span>{t('groupChat.noSelection')}</span>
      </div>
    </div>
  )

  const details =
    activeSession != null ? (
      <GroupDetailsPane
        key={activeSession.id}
        sessionId={activeSession.id}
        session={activeSession}
        memberIds={parseMembersJson(activeSession.members_json ?? null)}
        memberMeta={memberMeta}
        candidates={candidates}
        labsOn={labsOn}
        onClose={() => setDetailsOpen(activeSession.id, false)}
        onRename={(title) => rename(activeSession.id, title)}
        onDelete={() => remove(activeSession.id)}
        onMembersChanged={invalidate}
      />
    ) : null

  // 话题面顶替右栏；`key` 带话题 id，换话题整体重挂（数据 hook 同群视图，按 key 重跑）。
  const threadPane =
    activeSession != null && activeThreadId != null ? (
      <GroupThreadPane
        key={`${activeSession.id}:${activeThreadId}`}
        groupId={activeSession.id}
        threadId={activeThreadId}
        group={activeSession}
        memberMeta={memberMeta}
        initialLive={liveBySession.get(activeThreadId) ?? null}
        onClose={() => setActiveThread(activeSession.id, null)}
      />
    ) : null
  const sidePane = threadPane ?? (detailsOpen ? details : null)
  // 右栏开合带着宽度一起走，消息流不会一下子跳 300 px。
  const { shouldRender: paneMounted, scopeRef: paneRef } = useExitAnimation<HTMLElement>(
    sidePane != null,
    {
      backdrop: false,
      from: { autoAlpha: 0, width: 0 },
      to: { width: DETAILS_WIDTH },
      enterDuration: PANE_TOGGLE_S,
      exitDuration: PANE_TOGGLE_S
    }
  )
  const reduceMotion = useReducedMotion()

  const dialog = (
    <NewGroupDialog
      open={dialogOpen}
      onOpenChange={setDialogOpen}
      candidates={candidates}
      labsOn={labsOn}
      onCreated={(session) => {
        setDraftSession(session)
        setActiveId(session.id)
        invalidate()
        if (narrow) setMobileDetail(true)
      }}
    />
  )

  if (narrow) {
    return (
      <div className="flex h-full w-full flex-col">
        {mobileDetail && activeSession ? (
          <>
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-ink-border px-2">
              <HoverTip asChild text={t('agents.reports.backToList')}>
                <button
                  type="button"
                  onClick={() => setMobileDetail(false)}
                  aria-label={t('agents.reports.backToList')}
                  className="grid size-8 place-items-center rounded-md text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
                >
                  <ChevronLeft size={16} strokeWidth={2} />
                </button>
              </HoverTip>
              <span className="truncate text-body font-medium text-ink-fg">
                {activeSession.title ?? t('groupChat.defaultTitle')}
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{detail}</div>
          </>
        ) : (
          <div className="h-full w-full">{list}</div>
        )}
        {/* 窄屏没有第三栏的宽度：详情面 / 话题面改抽屉（同一份组件，壳不同）。 */}
        <Drawer
          open={sidePane != null}
          onOpenChange={(open) => {
            if (open || activeSession == null) return
            if (activeThreadId != null) setActiveThread(activeSession.id, null)
            else setDetailsOpen(activeSession.id, false)
          }}
          ariaLabel={t(
            activeThreadId != null ? 'groupChat.thread.paneTitle' : 'groupChat.details.title'
          )}
          width={DETAILS_WIDTH}
        >
          {sidePane}
        </Drawer>
        {dialog}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0">
      {list}
      <div className="flex min-w-0 flex-1 flex-col">{detail}</div>
      {paneMounted && (
        <aside
          ref={paneRef}
          className="glass-panel relative h-full w-[300px] shrink-0 overflow-hidden border-l border-ink-border"
        >
          {/* 话题面与详情面互换时两层叠着淡入淡出；收起时内容也由它留到淡出播完。 */}
          <AnimatePresence initial={false}>
            {sidePane != null && (
              <motion.div
                key={threadPane != null ? 'thread' : 'details'}
                className="absolute inset-y-0 left-0 flex w-[299px] flex-col"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: reduceMotion ? 0 : PANE_SWAP_S, ease: EASE_OUT }}
              >
                {sidePane}
              </motion.div>
            )}
          </AnimatePresence>
        </aside>
      )}
      {dialog}
    </div>
  )
}
