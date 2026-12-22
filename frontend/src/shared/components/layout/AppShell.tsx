// 应用外壳单例 (task 08-20-perf-shell-prefetch-sidebar §②)。
//
// TitleBar + Sidebar + StatusBar 由 RootLayout 渲染**一次**, <Outlet/> 只换中间
// 内容区。此前 InboxLayout / PageFrame 各渲染一份同样的壳 ⇒ 每次路由切换整个
// Sidebar 树 remount: 文件夹树 / mailboxes / settings / flags 等 query 反复
// mount/unmount, 滚动位置与展开态全丢 (lane-c P0-2)。单例化后这些 query 常驻
// active、永不被 GC, Sidebar 内 useEffect 注册的全局监听也恒为单份。
//
// children 渲染进中间 flex 行 —— 路由组件返回的顶层节点就是该行的**直接 flex
// item** (InboxLayout 的 master-detail 容器 / PageFrame 的 <main> + rightDock)。
// 🔴 这个兄弟位是 AssistantChatDock sidebar 模式挤压正文的前提 (dock 头注释),
// 别在 children 外再包一层 div。
//
// 中间这一行就是内容板 `.app-canvas`：不透明底、圆角、裁切都由它给，第二列、页面和 AI
// 侧栏不再铺底。顶栏和 56px 导轨在它外面，直接露出外壳底色（`body::before`）。几何见
// nav-shell.css。

import { ShellChatDock } from '@shared/assistant/modal/ShellChatDock'
import { useNavRailHidden, useNavShell } from '@shared/state/nav-shell'

import { Sidebar } from './Sidebar'
import { TitleBar } from './TitleBar'

// 08-27 标签工作区批：底部 StatusBar（24px 六段 footer）随原型退役 —— sync 段迁
// 「运维」格上的状态点（IconRail），更新指示本就在 TitleBar 的 UpdateIndicator，版本号
// 在设置域面板 footer；其余段是纯展示，随组件删。
export function AppShell({ children }: { children: React.ReactNode }): React.ReactElement {
  const navMode = useNavShell((s) => s.mode)
  const railHidden = useNavRailHidden()
  return (
    <div className="flex flex-col h-full overflow-hidden text-ink-fg">
      <TitleBar />
      <div
        className="app-body"
        data-nav-mode={navMode}
        data-rail-hidden={railHidden ? '' : undefined}
      >
        <div className="app-canvas">
          <Sidebar />
          {children}
          <ShellChatDock />
        </div>
      </div>
    </div>
  )
}
