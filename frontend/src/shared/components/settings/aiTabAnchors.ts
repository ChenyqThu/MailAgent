// 设置里能跳过去的小节：锚点 id、落点的上方留白，以及跳过去的动作。
//
// id 的单源是 `@shared/lib/settingsTabs`（零依赖叶子，路由和 AI 网关也要读），每个锚点在
// 哪个子页见 `@shared/lib/settingsPages`。

import {
  AI_TAB_ANCHOR_IDS,
  LLM_PROVIDER_ANCHOR_PREFIX,
  SETTINGS_ANCHORS
} from '@shared/lib/settingsTabs'

export { AI_TAB_ANCHOR_IDS }

/** 固定在顶部的操作条和重启横幅会盖住 scrollIntoView 的落点。它们的总高度由 SettingsShell
 *  量出来写进 `--settings-header-h`，再多留 1rem。 */
export const AI_TAB_ANCHOR_SCROLL_MT = 'scroll-mt-[calc(var(--settings-header-h,3rem)+1rem)]'

/** 单个 provider 卡的锚点 id（比「模型服务」整区更精确的落点）。
 *  🔴 两处消费：`ProviderCard` 的根元素挂它，composer 模型选择器的组标题齿轮跳它 —— 故
 *  必须是函数不是字面量，否则第二处就是手抄（provider id 由用户自定义，值域无限）。
 *  provider id 允许出现 CSS/id 里合法但选择器不友好的字符，这里只做 id 属性用（走
 *  `getElementById`，不进 querySelector），无需转义。 */
export function llmProviderAnchorId(providerId: string): string {
  return `${LLM_PROVIDER_ANCHOR_PREFIX}${providerId}`
}

/** 每次跳转开始时在 window 上发出，detail 是锚点 id。目标在另一个子页时，SettingsShell 据此先换页。 */
export const FOCUS_ANCHOR_EVENT = 'mailagent:focus-anchor'

/** 目标可能在**另一条路由**或另一个子页上，要等导航之后才挂载 —— 所以不是「navigate 完就
 *  scrollIntoView」（那一刻目标元素还不存在），而是有界地等它出现。
 *
 *  `fallbackId` 用于「精确落点可能不存在」的深链（如按 provider id 跳某张卡，而那个 provider
 *  刚被删掉）：主目标等满预算仍没出现就退到它。都找不到就安静放弃，不留一个永不结束的轮询。 */
export function scrollToAnchorWhenReady(id: string, fallbackId?: string, budgetMs = 2000): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(FOCUS_ANCHOR_EVENT, { detail: id }))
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
