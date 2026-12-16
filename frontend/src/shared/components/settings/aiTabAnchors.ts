// 设置-AI 页的锚点清单（08-01 PR4 · T2 lane）—— 右侧 SectionAnchorNav 的单一事实源。
//
// 为什么单独一个模块：id 要在**两个地方**用上 —— AiTab（自己那几个 Section 的外裹
// wrapper）与 CustomAiSection（Custom AI 家族那几个），再加上组装给 SectionAnchorNav 的
// items 清单。三处手抄同一串字面量 = 改一处漏两处、导航条目静默消失（组件会把找不到
// 目标的条目过滤掉，所以漏了**不会报错**，只会安静地少一行）。故 id 落在这里，两个
// 消费方都从这里读。
//
// 🔴 `skillPacks` / `exec` 两个 id 是**存量**的（SystemCapabilitiesSection 的交叉引用
// 跳转在消费），所以从 SYSTEM_CAP_SCROLL_TARGETS **导入**而不是重打一遍字面量 —— 那两
// 个字符串已经有 owner 了，这里再抄一份就是第二处手抄。它们已下沉到零依赖叶子
// ./custom-ai/scrollTargets（本模块因此不必为两个字符串把整棵组件依赖树拉进来）。
//
// items 是**静态候选**清单：受 flag 门控整体 return null 的区块（模型服务 / connectors /
// 技能包 / user.md 编译 / 身份文档 / 自动化策略）照常列在这里，由 SectionAnchorNav 在运
// 行时按「目标元素存在且 offsetHeight > 0」过滤。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { SectionAnchorItem } from '@shared/components/ui/section-anchor-nav'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { SYSTEM_CAP_SCROLL_TARGETS } from './custom-ai/scrollTargets'

/** 设置-AI 各区块的锚点 id。值即 DOM id，外裹 wrapper 用它，nav 用它跳转。 */
export const AI_TAB_ANCHOR_IDS = {
  modelServices: 'settings-ai-model-services',
  privacyMask: 'settings-ai-privacy-mask',
  usage: 'settings-ai-usage',
  gateway: 'settings-ai-gateway',
  translate: 'settings-ai-translate',
  imageGenModel: 'settings-ai-image-gen-model',
  cache: 'settings-ai-cache',
  autoTitle: 'settings-ai-auto-title',
  teamsDigest: 'settings-ai-teams-digest',
  autoCompact: 'settings-ai-auto-compact',
  approval: 'settings-ai-approval',
  skills: 'settings-ai-skills',
  connectors: 'settings-ai-connectors',
  imFeishu: 'settings-ai-im-feishu',
  systemCapabilities: 'settings-ai-system-capabilities',
  skillPacks: SYSTEM_CAP_SCROLL_TARGETS.skillPacks,
  memory: 'settings-ai-memory',
  userMdCompile: 'settings-ai-user-md-compile',
  memoryCaptureModel: 'settings-ai-memory-capture-model',
  standingDocs: 'settings-ai-standing-docs',
  execPolicy: SYSTEM_CAP_SCROLL_TARGETS.exec
} as const

/** 固定在顶部的搜索框、重启横幅和锚点条会盖住 scrollIntoView 的落点。它们的总高度由
 *  SettingsShell 量出来写进 `--settings-header-h`，再多留 1rem。 */
export const AI_TAB_ANCHOR_SCROLL_MT = 'scroll-mt-[calc(var(--settings-header-h,3rem)+1rem)]'

/** 单个 provider 卡的锚点 id（比「模型服务」整区更精确的落点）。
 *  🔴 两处消费：`ProviderCard` 的根元素挂它，composer 模型选择器的组标题齿轮跳它 —— 故
 *  必须是函数不是字面量，否则第二处就是手抄（provider id 由用户自定义，值域无限）。
 *  provider id 允许出现 CSS/id 里合法但选择器不友好的字符，这里只做 id 属性用（走
 *  `getElementById`，不进 querySelector），无需转义。 */
export function llmProviderAnchorId(providerId: string): string {
  return `settings-ai-llm-provider-${providerId}`
}

/** 设置页在**另一条路由**上，AiTab 要等这次导航之后才挂载 —— 所以不是「navigate 完就
 *  scrollIntoView」（那一刻目标元素还不存在，滚了个寂寞），而是有界地等它出现。
 *
 *  `fallbackId` 用于「精确落点可能不存在」的深链（如按 provider id 跳某张卡，而那个 provider
 *  刚被删掉）：主目标等满预算仍没出现就退到它。都找不到就安静放弃 —— 用户此时已经在 AI tab
 *  上，最坏是自己往下滚一屏，而不是留一个永不结束的轮询。 */
export function scrollToAnchorWhenReady(id: string, fallbackId?: string, budgetMs = 2000): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('mailagent:focus-anchor', { detail: id }))
  const jump = ++latestJump
  const isLatest = (): boolean => jump === latestJump
  const deadline = Date.now() + budgetMs
  const tick = (): void => {
    if (!isLatest()) return
    const expired = Date.now() >= deadline
    const el =
      document.getElementById(id) ??
      (expired && fallbackId ? document.getElementById(fallbackId) : null)
    if (el) land(el, isLatest)
    else if (!expired) window.requestAnimationFrame(tick)
  }
  window.requestAnimationFrame(tick)
}

/** 目标在收起的折叠区里时，从目标往上冒泡；AdvancedDisclosure 收到后展开。 */
export const REVEAL_ANCHOR_EVENT = 'mailagent:reveal-anchor'

/** 折叠区展开动画的时长（CollapsibleRegion 的 220ms）加一点余量。没展开完就滚，页尾的目标滚不到位。 */
const REVEAL_MS = 260
const FLASH_MS = 1200
const FOCUS_BUDGET_MS = 600

/** 只有最近一次跳转算数，前一次还没落地的作废。 */
let latestJump = 0

function land(el: HTMLElement, isLatest: () => boolean): void {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const arrive = (): void => {
    if (!isLatest()) return
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
    if (el.id !== SETTINGS_ANCHORS.page) flash(el)
    focusAnchor(el, isLatest)
  }
  if (!el.closest('[inert]')) {
    arrive()
    return
  }
  el.dispatchEvent(new CustomEvent(REVEAL_ANCHOR_EVENT, { bubbles: true }))
  window.setTimeout(arrive, reduceMotion ? 0 : REVEAL_MS)
}

function flash(el: HTMLElement): void {
  el.setAttribute('data-anchor-flash', '')
  window.setTimeout(() => el.removeAttribute('data-anchor-flash'), FLASH_MS)
}

/** 让接下来的 Tab 从目标开始。切换分节有淡入动画，头几帧内容不可见，焦点放不上去，所以逐帧重试。 */
function focusAnchor(el: HTMLElement, isLatest: () => boolean): void {
  if (!el.hasAttribute('tabindex')) {
    el.tabIndex = -1
    el.setAttribute('data-anchor-target', '')
    el.addEventListener(
      'blur',
      () => {
        el.removeAttribute('tabindex')
        el.removeAttribute('data-anchor-target')
      },
      { once: true }
    )
  }
  const deadline = Date.now() + FOCUS_BUDGET_MS
  const tick = (): void => {
    if (!isLatest()) return
    el.focus({ preventScroll: true })
    if (document.activeElement !== el && Date.now() < deadline) window.requestAnimationFrame(tick)
  }
  tick()
}

/** 锚点条目（label 复用各区块自己的标题 key —— 导航文案与区块标题永远一致，不另起一套）。 */
export function useAiTabAnchorItems(): SectionAnchorItem[] {
  const { t } = useTranslation()
  return React.useMemo(
    () => [
      { id: AI_TAB_ANCHOR_IDS.modelServices, label: t('settings.providers.title') },
      { id: AI_TAB_ANCHOR_IDS.privacyMask, label: t('settings.privacyMask.title') },
      { id: AI_TAB_ANCHOR_IDS.usage, label: t('settings.usageDashboard.title') },
      { id: AI_TAB_ANCHOR_IDS.gateway, label: t('settings.ai.title') },
      { id: AI_TAB_ANCHOR_IDS.translate, label: t('settings.ai.translate.title') },
      { id: AI_TAB_ANCHOR_IDS.imageGenModel, label: t('settings.imageGenModel.title') },
      { id: AI_TAB_ANCHOR_IDS.cache, label: t('settings.ai.cache.title') },
      { id: AI_TAB_ANCHOR_IDS.autoTitle, label: t('settings.ai.autoTitle.title') },
      { id: AI_TAB_ANCHOR_IDS.teamsDigest, label: t('settings.ai.teamsDigest.title') },
      { id: AI_TAB_ANCHOR_IDS.autoCompact, label: t('settings.ai.autoCompact.title') },
      { id: AI_TAB_ANCHOR_IDS.approval, label: t('settings.ai.approval.title') },
      { id: AI_TAB_ANCHOR_IDS.skills, label: t('settings.skills.title') },
      { id: AI_TAB_ANCHOR_IDS.connectors, label: t('settings.connectors.title') },
      { id: AI_TAB_ANCHOR_IDS.imFeishu, label: t('settings.imFeishu.title') },
      { id: AI_TAB_ANCHOR_IDS.systemCapabilities, label: t('settings.systemCapabilities.title') },
      { id: AI_TAB_ANCHOR_IDS.skillPacks, label: t('settings.skillPacks.title') },
      { id: AI_TAB_ANCHOR_IDS.memory, label: t('settings.aiMemory.title') },
      { id: AI_TAB_ANCHOR_IDS.userMdCompile, label: t('settings.userMdCompile.title') },
      { id: AI_TAB_ANCHOR_IDS.memoryCaptureModel, label: t('settings.memoryCaptureModel.title') },
      { id: AI_TAB_ANCHOR_IDS.standingDocs, label: t('settings.standingDocs.title') },
      { id: AI_TAB_ANCHOR_IDS.execPolicy, label: t('settings.execPolicy.title') }
    ],
    [t]
  )
}
