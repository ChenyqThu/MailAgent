// Active email selection. Drives the EmailDetail pane and the J/K keyboard
// navigation hook. Sibling to state/mailbox.ts on purpose:
//   - mailbox.active is the user's *folder pick* (TanStack Query cache key);
//   - active-email.activeInternalId is the user's *row pick* within that
//     folder.
// Coupling them would force the query cache to bust on every email click;
// keeping them split lets the list stay warm.
//
// task 08-27 P2 Lane W —— 降为「激活邮件标签 targetId 的投影」：
//   - `setActive` 保留签名作为**唯一桥**（15+ 调用点不散改），内部转发标签 store：
//     默认复用浏览标签；偏好「每封新开」时开未保留的新标签（满额按 LRU 挤掉最旧的）；
//     `mode:'open'` 显式保留（右键「在新标签页打开」）；`mode:'replace'` 恒走浏览规则
//     （J/K · 归档/删除后续选 · 冷启动选第一条）；
//   - 标签 store 侧的激活变化（标签条点击 / 关标签后继承 / 重启恢复）经下方订阅
//     反向投影回来，并带 navTarget 语义（目标可能不在当前列表，豁免 active-reset
//     抢选中 + 让列表滚动定位）；
//   - `setActive(null)`（窄屏返回 / 回到列表）让邮件停在空详情区：标签都留着，只是没有一个高亮 ——
//     关标签的语义归标签条 / ⌘W。
//   - 持久化随标签 store 走（老的 mailagent.activeEmail localStorage 键退役）。
//   - 🔴 popout 窗不渲染标签条（tab-workspace 头注释），在 popout 下 setActive 退回
//     纯本地状态，绝不写标签 store（会覆盖主窗的持久化标签集）。

import { create } from 'zustand'

import { usePopoutMode } from './popout-mode'
import { selectActiveTargetId, useTabWorkspace } from './tab-workspace'
import { deselectObjectTab, openObjectTab, replaceObjectTab } from './tab-workspace-bridge'

/** 当前邮件是怎么选中的。'user' = 用户自己选的，包括处理完一封后换到的下一封；
 *  'auto' = 列表替用户补选的，用户未必在看，不据此标已读。 */
export type ActiveSource = 'user' | 'auto'

interface ActiveEmailStore {
  activeInternalId: number | null
  activeSource: ActiveSource
  /** 这封不是点开的：在列表里顺次换到（J/K、上一封 / 下一封、处理完换到相邻一封、自动补选），
   *  或启动时恢复出来。这时打开的草稿或回复不抢焦点，否则接着按 J 会打进正文。 */
  walked: boolean
  // Currently-displayed list order (date-desc, post-filter). Published by
  // EmailList so cross-pane consumers (EmailToolbar prev/next via EmailDetail)
  // can navigate with the same pickRow semantics as J/K, without
  // re-deriving the list. Not persisted — rebuilt on every list render.
  orderedIds: ReadonlyArray<number>
  // 列表里此刻有自己一行的邮件，按显示顺序；不含折叠的线程和日期组里的成员。由 EmailList 发布。
  visibleIds: ReadonlyArray<number>
  /** 折叠着的线程：每个成员（含母行那封）→ 整条线程的成员。对它们「标记完成」就是整条线程
   *  办完。由 EmailList 发布。 */
  collapsedThreads: ReadonlyMap<number, ReadonlyArray<number>>
  // 显式"导航目标"id —— 搜索跳转(CommandPalette)打开一封当前列表里没有的邮件时
  // 设它。EmailList 的 active-reset 会豁免这个 id(否则它发现 activeId 不在当前
  // (可能陈旧/未分页到的)列表里, 立刻把 active 重置成列表第一封, 抢掉跳转目标)。
  // 目标真正出现在列表里后清空, 之后手动切邮箱恢复正常 reset。普通选择(行点击/
  // J-K/reset)调 setActive(id) 不带 navTarget → 清空它(普通选择优先于旧跳转目标)。
  navTargetId: number | null
  setActive(
    id: number | null,
    opts?: {
      navTarget?: boolean
      mode?: 'open' | 'replace'
      title?: string
      /** 默认 'user'。 */
      source?: ActiveSource
    }
  ): void
  /** 用户开始读自动补选的这封了，此后按自己选中的处理。 */
  confirmActive(): void
  clearNavTarget(): void
  setOrderedIds(ids: ReadonlyArray<number>): void
  setVisibleIds(ids: ReadonlyArray<number>): void
  setCollapsedThreads(threads: ReadonlyMap<number, ReadonlyArray<number>>): void
}

// 冷启动初值 = 恢复的标签集里激活的那封（tab-workspace 在模块 init 时已 hydrate）。
// navTarget 同步给同一个 id：恢复的邮件可能不在当前列表（别的文件夹 / 未分页到），
// 不豁免的话 useEmailListRows 的 active-reset 会当场把恢复的标签 replace 成列表第一封。
function restoredActive(): number | null {
  return selectActiveTargetId(useTabWorkspace.getState(), 'email')
}

export const useActiveEmail = create<ActiveEmailStore>((set, get) => {
  const initial = restoredActive()
  return {
    activeInternalId: initial,
    activeSource: 'user',
    walked: initial !== null,
    orderedIds: [],
    visibleIds: [],
    collapsedThreads: new Map(),
    navTargetId: initial,
    setOrderedIds(ids) {
      set({ orderedIds: ids })
    },
    setVisibleIds(ids) {
      set({ visibleIds: ids })
    },
    setCollapsedThreads(threads) {
      set({ collapsedThreads: threads })
    },
    confirmActive() {
      set({ activeSource: 'user' })
    },
    setActive(id, opts) {
      // 先落本地再转发：转发引起的标签 store 提交会触发下方订阅，此刻投影值已相等
      // → 订阅不再覆写（保住本次调用自己的 navTarget 语义）。
      const { activeInternalId, activeSource, walked, navTargetId } = get()
      const prev = { activeInternalId, activeSource, walked, navTargetId }
      set({
        activeInternalId: id,
        activeSource: opts?.source ?? 'user',
        walked: opts?.mode === 'replace',
        navTargetId: opts?.navTarget && id !== null ? id : null
      })
      if (usePopoutMode.getState().isPopout) return
      if (id === null) {
        deselectObjectTab('email')
        return
      }
      const accepted =
        opts?.mode === 'open'
          ? openObjectTab('email', id, opts?.title)
          : opts?.mode === 'replace' || !useTabWorkspace.getState().emailOpenInNewTab
            ? replaceObjectTab('email', id, opts?.title)
            : openObjectTab('email', id, opts?.title, false)
      // 标签满且全 locked 被拒（toast「标签已满」已出）→ 回滚本地投影（check 波3 续改）。
      // 不回滚 = 详情区显示新邮件、标签条还高亮旧标签，且点那个高亮标签 activateTab
      // 因 active === id 早退，必须点别的标签才能恢复。
      if (!accepted) set(prev)
    },
    clearNavTarget() {
      set({ navTargetId: null })
    }
  }
})

// 标签 store → 投影（响应式反向同步）。只对「激活邮件目标**变化**」动作，无关的标签提交
// （updateTab 之类）不碰投影。
useTabWorkspace.subscribe((state, prev) => {
  if (usePopoutMode.getState().isPopout) return
  const projected = selectActiveTargetId(state, 'email')
  if (projected === selectActiveTargetId(prev, 'email')) return
  const cur = useActiveEmail.getState().activeInternalId
  if (projected === null) {
    // 停在空详情区，或去了别的主菜单。
    if (cur !== null) useActiveEmail.setState({ activeInternalId: null, navTargetId: null })
    return
  }
  if (projected !== cur) {
    // 标签条激活 / 关标签后继承 —— navTarget 语义：目标可能不在当前列表。
    useActiveEmail.setState({
      activeInternalId: projected,
      activeSource: 'user',
      walked: false,
      navTargetId: projected
    })
  }
})

// ---- J / K 与上一封 / 下一封 ---------------------------------------------------

/**
 * 从正在看的 `current` 往下（dir 1）或往上（dir -1）走一行，只在列表里有自己一行的邮件
 * （`visibleIds`）之间走：折叠的线程整条算一行，折叠的日期组整组跳过。到头返回 null，不绕回。
 *
 * `current` 没有自己一行时：`cursorId` 是代表它的那一行（折叠线程的母行）；传 null 表示没有
 * 哪一行代表它（在折叠的日期组里），取它在 `orderedIds` 里前后最近的行。
 */
export function pickRow(
  visibleIds: ReadonlyArray<number>,
  orderedIds: ReadonlyArray<number>,
  current: number | null,
  dir: 1 | -1,
  cursorId: number | null
): number | null {
  if (visibleIds.length === 0) return null
  if (current === null) return visibleIds[0]!
  let from = visibleIds.indexOf(current)
  if (from === -1 && cursorId !== null) from = visibleIds.indexOf(cursorId)
  if (from === -1) {
    const pos = orderedIds.indexOf(current)
    if (pos === -1) return visibleIds[0]!
    const visible = new Set(visibleIds)
    for (let i = pos + dir; i >= 0 && i < orderedIds.length; i += dir) {
      if (visible.has(orderedIds[i]!)) return orderedIds[i]!
    }
    return null
  }
  return visibleIds[from + dir] ?? null
}
