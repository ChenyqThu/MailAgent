// 步骤清单里的「实时观看」（阶段 3 契约第 11 节）：点了以后按电脑操作当前的活动决定做什么。
// 内置浏览器就是电脑操作正在驱动的页面，直接打开；桌面上的操作由置顶浮层显示，步骤下面补一张小卡。

import type { ActivityLiveKind } from '@shared/agent-activity/types'
import type { ComputerUseActivityState } from '@shared/computerUseOverlayContract'
import { caps } from '@shared/lib/caps'
import { useManagedBrowserUi } from '@shared/state/managed-browser-ui'
import { openBrowserTab } from '@shared/state/tab-workspace-bridge'

/** 能不能拿到电脑操作的活动状态：网页版没有 IPC，活动永远是空闲 */
const hasDesktopBridge = (): boolean => caps.computerUseActivity

export type LiveWatchAction = 'open-browser' | 'peek' | 'none'

/**
 * 网页版没有 IPC，拿不到电脑操作的活动：只有浏览器类的调用保留入口，
 * 电脑类的去掉，步骤清单就不会出现一个点了没用的按钮。
 */
export function watchableLive(live: ActivityLiveKind | undefined): ActivityLiveKind | undefined {
  if (live === 'computer' && !hasDesktopBridge()) return undefined
  return live
}

export function liveWatchAction(
  kind: ActivityLiveKind,
  activity: ComputerUseActivityState,
  hasIpc: boolean
): LiveWatchAction {
  if (!hasIpc) return kind === 'browser' ? 'open-browser' : 'none'
  if (!activity.active) return 'none'
  return activity.surface === 'browser'
    ? 'open-browser'
    : activity.surface === 'desktop'
      ? 'peek'
      : 'none'
}

/** 执行「打开内置浏览器」这一支；要不要弹小卡由调用方按返回值决定 */
export function watchLive(kind: ActivityLiveKind): LiveWatchAction {
  const action = liveWatchAction(kind, useManagedBrowserUi.getState().activity, hasDesktopBridge())
  if (action === 'open-browser') openBrowserTab()
  return action
}
