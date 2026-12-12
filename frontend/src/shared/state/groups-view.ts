// L4 群聊 — 群聊域的跨栏视图状态（09-02 对话域拆分前叫 `sessions-segment`，那时它还多
// 一维「AI｜群聊」分段；群聊升一级域后分段没有了，剩下的两件都是群聊自己的状态）。
//
// 模块级 zustand store（keyboard-help / ai-chat-panel 同款房规）：当前群聊会话不落在组件
// state 里 —— HMR / 路由 remount / 窄屏列表-详情切换都不该把用户已选的群踢回默认值。
// 不持久化（重启回未选中是合理默认）。

import { create } from 'zustand'

/** 删除群聊走延迟提交（`deferCommit` 的 `hide.scope`）：撤销窗口内，列出群聊的地方都用
 *  `useDeferredHidden(GROUP_SESSION_HIDE_SCOPE)` 把待删除的那几个过滤掉。 */
export const GROUP_SESSION_HIDE_SCOPE = 'group-session'

interface GroupsViewStore {
  /** 当前选中的群聊会话 id（null = 未选中/空态）。跨 remount 保留。 */
  activeGroupSessionId: number | null
  setActiveGroupSessionId(id: number | null): void
  /** 群详情面的开合，**按群记忆**（缺键 = 关）：右栏是常驻面不是模态，切回某个群应该还是
   *  离开时那副样子；一个全局 boolean 会让「在 A 群开着」跟着切到 B 群。 */
  detailsOpenBySession: Record<number, boolean>
  setDetailsOpen(sessionId: number, open: boolean): void
  /** T3 — 当前打开的话题，**按群记忆**（缺键 / null = 没开话题），理由同 detailsOpenBySession。
   *  🔴 与详情面**互斥**：话题面顶替右栏，开一个就该收起另一个 —— 互斥由消费方（工作区）执行，
   *  store 只存两件事实，不在这里替调用方做联动（那会让「同时收起」也做不到）。 */
  activeThreadBySession: Record<number, number | null>
  setActiveThread(sessionId: number, threadId: number | null): void
}

export const useGroupsView = create<GroupsViewStore>((set) => ({
  activeGroupSessionId: null,
  setActiveGroupSessionId: (id) => set({ activeGroupSessionId: id }),
  detailsOpenBySession: {},
  setDetailsOpen: (sessionId, open) =>
    set((s) => ({ detailsOpenBySession: { ...s.detailsOpenBySession, [sessionId]: open } })),
  activeThreadBySession: {},
  setActiveThread: (sessionId, threadId) =>
    set((s) => ({ activeThreadBySession: { ...s.activeThreadBySession, [sessionId]: threadId } }))
}))
