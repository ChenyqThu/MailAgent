// 平台能力表。远程 web 版、Windows 上做不了的事，菜单、⌘K、快捷键提示和空态文案都读这一张表：
// 组件不直接问「是不是 web 构建」，问「有没有这个能力」。
//
//   if (!caps.aiRewrite) return <Hint>{capReason('aiRewrite', t)}</Hint>
//
// 每次读取现算（不在模块加载时定死），vi.stubEnv('VITE_BUILD_TARGET', 'web') 之后读到的就是 web 的值。

import type { TFunction } from 'i18next'

import { canInvokeElectronIpc } from '@shared/ipc/client'
import { isWebBuild } from '@shared/lib/buildTarget'
import { detectUiPlatform } from '@shared/lib/mailBackend'

const PROBES = {
  /** 撰写里的 AI 改写（改写服务在本机）。 */
  aiRewrite: () => !isWebBuild(),
  /** 资料库里直接预览网页文件（靠桌面端的 libpreview:// 协议）。 */
  libPreviewHtml: () => !isWebBuild(),
  /** 交给系统处理文件：用系统应用打开、在访达中显示、移到系统废纸篓、添加本机文件夹。 */
  nativeFiles: () => canInvokeElectronIpc(),
  /** 日历的周期会议扫描。 */
  calendarDiscover: () => !isWebBuild(),
  /** 把对话拆到独立窗口。 */
  secondWindow: () => !isWebBuild(),
  /** 检查更新、下载并重启安装。 */
  updater: () => !isWebBuild(),
  /** 添加和连接连接器：授权回调走本机地址，本机运行时装在这台电脑上。 */
  connectorSetup: () => !isWebBuild(),
  /** 在本机部署、启停后台进程（内置 DavMail、重启后台服务）。 */
  localServices: () => canInvokeElectronIpc(),
  /** 添加和管理用扫码连接的手机：允许之前要在这台电脑跟前核对数字。 */
  phonePairing: () => !isWebBuild(),
  /** 改写本机配置里的密钥和连接参数。 */
  envWrite: () => !isWebBuild(),
  /** ⌘K 的 AI 搜索（模型密钥在本机）。 */
  localSearchAgent: () => !isWebBuild(),
  /** 资料库整个域（v1 只在 macOS 桌面端）。 */
  libraryDomain: () => !isWebBuild() && detectUiPlatform() === 'darwin',
  /** 更换应用图标。 */
  appIcon: () => !isWebBuild(),
  /** 能拿到电脑操作的活动状态（靠桌面端的 IPC）：事项步骤里的「实时观看」。 */
  computerUseActivity: () => canInvokeElectronIpc(),
  /** 窄屏下把导航收成抽屉（只有 web 版会窄到需要）。 */
  offCanvasNav: () => isWebBuild()
} as const satisfies Record<string, () => boolean>

export type CapId = keyof typeof PROBES

export const CAP_IDS = Object.keys(PROBES) as readonly CapId[]

/** `caps.x`：当前环境有没有这个能力。 */
export const caps: { readonly [K in CapId]: boolean } = Object.defineProperties(
  {},
  Object.fromEntries(CAP_IDS.map((id) => [id, { get: PROBES[id], enumerable: true }]))
) as { readonly [K in CapId]: boolean }

/** 这个能力现在为什么用不了，用于禁用按钮和菜单项的说明；用得了时返回 null。 */
export function capReason(id: CapId, t: TFunction): string | null {
  return caps[id] ? null : t(`caps.${id}.reason`)
}

/**
 * 浏览器自己占着、网页收不到的组合键（写法同 keymap 的 spec）。web 版的键位表不许用它们：
 * keymap.test 会拿 web 版每条接线的键来比。
 */
export const BROWSER_RESERVED_COMBOS: readonly string[] = [
  'cmd+t',
  'cmd+w',
  'cmd+n',
  'shift+cmd+t',
  'shift+cmd+n',
  'ctrl+tab',
  'ctrl+shift+tab',
  ...Array.from({ length: 9 }, (_, i) => `cmd+${i + 1}`)
]
