// Sprint 7 D2 — registers the GLOBAL-scope keyboard bindings from
// `@shared/keymap` SSoT. Per-component handlers (J/K row nav, ⌘↩ send,
// ⌥B switch backend) stay where they are — those need access to local
// state. This component owns only the cross-cutting bindings that have
// no natural home:
//
//   - `?`     → open the help modal
//   - `⌘K`    → open the command palette
//   - `⌘,`    → navigate to /settings
//   - 标签工作区的 ⌘W / ⌘⇧T / ⌃⇥ / ⌘1-9（08-27 P2）—— 它们作用于全局标签 store，
//     没有哪个组件是天然的宿主。
//
// Mounted once at the App root next to ToastContainer.

import { useCallback } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { toggleLocale } from '@shared/i18n'

import { toggleAskAi } from '@shared/assistant/modal/askAi'
import { useKeymapAction, useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
// ⌘, / ⌘O 的**目标**来自 nav registry（与侧栏、⌘K jump 同一条 entry），**组合键**仍来自
// keymap.ts（registry 只引用它的 binding id）—— 两者都不在本文件写死。
import { navEntry, navigateToNavEntry } from '@shared/navigation/registry'
import { goBack, goForward } from '@shared/navigation/useNavHistory'
import { openNewChatTab } from '@shared/state/active-chat'
import { useCommandPalette } from '@shared/state/command-palette'
import { openKeyboardHelp } from '@shared/state/keyboard-help'
import { expandNavList, toggleNavPanel, useNavShell } from '@shared/state/nav-shell'
import { openNewCompose } from '@shared/state/compose-new'
import {
  closeActiveTab,
  cycleTab,
  jumpToSlot,
  openSearchTab,
  reopenClosedTab
} from '@shared/state/tab-commands'

// 模块级常量：entry 是静态数据，没必要每次 render 再查一次。
const settingsEntry = navEntry('settings')
const generalAgentEntry = navEntry('sessions')

// web 版写邮件、新标签、关标签是 ⌥ 组合，默认会被挡在输入框外；桌面版的 ⌘ 组合本来就不受影响。
const IN_EDITABLE = { allowInEditable: true }

export function GlobalShortcuts(): null {
  const navigate = useNavigate()

  const openHelp = useCallback((evt: KeyboardEvent) => {
    // 不拦的话，减弱动效时筛选框当场拿到焦点，这个「?」会打进去。
    evt.preventDefault()
    openKeyboardHelp()
  }, [])

  // Sprint 9 D4.2 (Sprint 7 review LOW #1) — ⌘K now toggles the palette
  // instead of just opening it, so a second ⌘K dismisses without forcing
  // Esc. The `toggle()` method existed on the zustand store since Sprint 7
  // but was unreachable (dead code) until now.
  const togglePalette = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    useCommandPalette.getState().toggle()
  }, [])

  // preventDefault：web 版的 ⌥N 不拦会在输入框里打出字符。
  const openCompose = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    openNewCompose()
    return true
  }, [])

  const goSettings = useCallback(() => {
    // Sprint 18 PR C — `/settings` now requires a `tab` search param
    // (validateSearch in router-instance.tsx). ⌘, lands the user on the
    // first tab; switching sections is the domain panel's job.
    navigateToNavEntry(navigate, settingsEntry)
  }, [navigate])

  // ⌘O — 进 AI Chat 域 (/sessions) **并开一个新会话标签**（09-02 对话域拆分；08-27 那版
  // 是「导航 + 在页内新建会话」，会话引擎在组件实例里、模块级 handler 够不着，故绕
  // ai-chat-panel 排一次性请求 —— `chats` 升对象域后新会话就是一个标签，那条通道退役）。
  // 连按三次 = 三个「新对话」标签（openTab 的去重键是 kind+targetId，临时 id 每次都新）。
  const openNewChat = useCallback(
    (evt: KeyboardEvent) => {
      evt.preventDefault()
      navigateToNavEntry(navigate, generalAgentEntry)
      openNewChatTab()
    },
    [navigate]
  )

  // ── 标签工作区（08-27 P2）───────────────────────────────────────────────
  // ⌘W —— 关掉当前对象标签。🔴 恒 preventDefault + 恒消费，包括主标签激活（关不掉）
  // 那一支：macOS windowMenu 的 close role 也绑 ⌘W，不拦下来就成了「想关标签，
  // 结果关了整个窗口」。同款「renderer preventDefault 盖过菜单加速键」的先例是
  // useCalendarShortcuts 的 ⌘R（viewMenu reload role）。关窗仍走红绿灯 / ⌘Q。
  // dogfood 波3：closeActiveTab 内部经 bridge 关闭守卫 —— dirty 草稿标签先弹确认。
  const closeTab = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    closeActiveTab()
    return true
  }, [])

  const reopenTab = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    reopenClosedTab()
    return true
  }, [])

  // ⌘T —— 打开「新标签页」（搜索单例；已开着则只激活）。preventDefault 防浏览器语义
  // 残留（Electron 无 tab role，但 ⌘ 组合恒消费与 ⌘W 同口径）。
  const newTab = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    openSearchTab()
    return true
  }, [])

  // ⌃⇥ / ⌃⇧⇥ —— 循环切标签。useShortcut 的 `ctrl` 是跨平台别名（⌘ 也算），这里要的是
  // **严格 ⌃**，故在 handler 里补一道 ctrlKey 判据；不匹配就不消费，让给后面的注册项。
  const cycleTabs = useCallback((evt: KeyboardEvent) => {
    if (!evt.ctrlKey) return false
    evt.preventDefault()
    cycleTab(evt.shiftKey ? -1 : 1)
    return true
  }, [])

  // ── 导航壳（09-01 侧栏批）：`[` 折叠 / 展开当前域二级栏；`]` 展开并聚焦二级栏首项。
  // 抽屉态两键作用于抽屉。preventDefault 防 `[` 落进正在聚焦的非编辑控件（如 range）。
  const toggleNav = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    toggleNavPanel()
    return true
  }, [])
  const expandNav = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    expandNavList()
    const { mode, domain } = useNavShell.getState()
    if (mode === 'drawer' || domain === null) return true
    // 展开后下一帧再聚焦：折叠态的二级栏 visibility:hidden，同一拍 focus 会落空。
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(
        '[data-nav-second] button, [data-nav-second] [role="button"], [data-nav-second] [tabindex="0"], [data-nav-second] input'
      )
      target?.focus()
    })
    return true
  }, [])

  // ── 前进后退 ────────────────────────────────────────────────────────────
  const stepHistory = useCallback((evt: KeyboardEvent, step: () => void): boolean => {
    // 输入法选词时按的键归输入法；编辑器自己用掉的（如减少缩进）归编辑器。
    if (evt.isComposing || evt.keyCode === 229 || evt.defaultPrevented) return false
    // 焦点在对话框里时，页面还压在它下面，不换页。
    if (evt.target instanceof Element && evt.target.closest('[aria-modal="true"]')) return false
    evt.preventDefault()
    step()
    return true
  }, [])
  const onBack = useCallback((evt: KeyboardEvent) => stepHistory(evt, goBack), [stepHistory])
  const onForward = useCallback((evt: KeyboardEvent) => stepHistory(evt, goForward), [stepHistory])

  // ⌘1-9 —— 位置上没有标签时也消费掉：⌘3 在只开了两个标签时该是「无事发生」，
  // 不该漏给别的 handler。
  const jumpTab = useCallback((evt: KeyboardEvent) => {
    evt.preventDefault()
    jumpToSlot(Number(evt.key))
    return true
  }, [])

  // `?` requires shift on US/UK keyboards; useShortcut ignores Shift for plain
  // symbol specs, so spec='?' matches the real Shift+/ keypress.
  useKeymapShortcut('shortcutHelp', openHelp)
  useKeymapShortcut('commandPalette', togglePalette)
  useKeymapShortcut('settings', goSettings)
  useKeymapAction('openAiPanel', toggleAskAi)
  useKeymapShortcut('generalAgent', openNewChat)
  // ⌘N — 写新邮件 (居中模态, ComposeNewModal 挂 RootLayout)。global scope: 任意
  // 页面可开, 与全局侧边栏「写邮件」按钮一致。焦点在输入框里也生效。
  useKeymapShortcut('composeNew', openCompose, IN_EDITABLE)
  useKeymapShortcut('toggleLocale', toggleLocale)
  useKeymapShortcut('navToggle', toggleNav)
  useKeymapShortcut('navExpandFocus', expandNav)
  useKeymapShortcut('navBack', onBack)
  useKeymapShortcut('navForward', onForward)
  useKeymapShortcut('tabNew', newTab, IN_EDITABLE)
  useKeymapShortcut('tabClose', closeTab, IN_EDITABLE)
  useKeymapShortcut('tabReopen', reopenTab)
  useKeymapShortcut('tabCycle', cycleTabs)
  useKeymapShortcut('tabJump', jumpTab)

  return null
}
