// 标签的键盘命令层：「按键 → store 动作」的翻译，都只作用于当前主菜单的标签。
//
// `tab-workspace.ts` 只管状态，**不出 toast、不认识 i18n**。「结果 → 提示」那段的单源是 bridge 的
// `announceTabResult`（点行 / 深链 / 键盘三条入口共用一份判据与词表）。

import { openCommandPalette } from '@shared/state/command-palette'
import {
  announceTabResult,
  openSearchTab,
  requestCloseTab
} from '@shared/state/tab-workspace-bridge'
import {
  isTabbedDomain,
  selectActiveId,
  tabsInDomain,
  useTabWorkspace
} from '@shared/state/tab-workspace'

/** ⌘T：打开「新标签页」。没有标签的主菜单里打开 ⌘K 搜索面板。 */
export function openNewTab(): void {
  if (isTabbedDomain(useTabWorkspace.getState().domain)) openSearchTab()
  else openCommandPalette()
}

/** 标签条上看到的顺序，不是最近使用的顺序 —— 位置直达要的是「屏幕上第几个」。 */
function tabOrder(): string[] {
  const { tabs, domain } = useTabWorkspace.getState()
  return tabsInDomain(tabs, domain).map((t) => t.id)
}

/** ⌘W。关掉正停在的标签；没有停在标签上时**什么也不做**。经 bridge 的关闭守卫：dirty 草稿标签先存成
 *  草稿再关。返回是否消费了这次意图 —— 调用方无论真假都要消费掉按键（见 GlobalShortcuts）。 */
export function closeActiveTab(): boolean {
  const id = selectActiveId(useTabWorkspace.getState())
  return id !== null && requestCloseTab(id)
}

/** ⌃⇥（`+1`）/ ⌃⇧⇥（`-1`）。到头回卷；没有停在标签上时从头（或从尾）开始。 */
export function cycleTab(direction: 1 | -1): boolean {
  const order = tabOrder()
  const state = useTabWorkspace.getState()
  const at = order.indexOf(selectActiveId(state) ?? '')
  const next =
    at < 0 ? order.at(direction === 1 ? 0 : -1) : order.at((at + direction) % order.length)
  if (next === undefined || next === order[at]) return false
  state.activateTab(next)
  return true
}

/** ⌘1-9。`position` 是 1 起的位置；位置上没有标签（开得不够多）→ 不动，返回 false。 */
export function jumpToTab(position: number): boolean {
  const id = tabOrder()[position - 1]
  if (id === undefined) return false
  useTabWorkspace.getState().activateTab(id)
  return true
}

/** ⌘⇧T。栈空静默忽略（按了没东西可恢复不该弹提示，`announceTabResult` 对 null 早退）；
 *  开不成的两种结局按共用判据出声。 */
export function reopenClosedTab(): boolean {
  const result = useTabWorkspace.getState().reopenLastClosed()
  announceTabResult(result)
  return result !== null && result.outcome !== 'rejected'
}
