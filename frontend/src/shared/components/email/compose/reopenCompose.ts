// 从提示（撤销发送、撤销丢弃、撤销删除、重新打开）把内容放回撰写窗口。提示点下去时原来的
// 面板早已卸载，用户也可能在别的页面，所以这里只依赖面板关闭前留下的上下文。

import type { QueryClient } from '@tanstack/react-query'
import i18next, { type TFunction } from 'i18next'

import type { ComposeMode, MailApi } from '@shared/api/types'
import {
  composePlaceKey,
  stashComposeHandoff,
  type ComposeHandoff,
  type ComposePlace
} from '@shared/state/compose-recovery'
import { useActiveEmail } from '@shared/state/active-email'
import { useComposeStore } from '@shared/state/compose'
import { useComposeNewStore } from '@shared/state/compose-new'
import { tabsInert } from '@shared/state/tab-workspace-bridge'

import { isOverlayMode } from './composeTabDraft'

// 引 i18next 单例而不是 `@shared/i18n`：理由同 deferredCommit。
export const tr = ((key: string, opts?: Record<string, unknown>) =>
  i18next.isInitialized ? i18next.t(key, opts) : key) as TFunction

/** 面板关闭之后仍要用到的东西，由面板在关闭前交出来。 */
export interface ComposeContext {
  api: MailApi
  queryClient: QueryClient
  /** 回到邮件页。独立窗口没有路由，是空操作。 */
  showMail: () => void
}

// ── 正开着的撰写面板 ─────────────────────────────────────────────────────

interface LiveComposer {
  isDirty: () => boolean
  /** 用交接过来的内容重新打开。 */
  remount: () => void
  /** 换一种回复方式，写好的内容带过去。 */
  switchMode: (next: ComposeMode) => void
}

const liveComposers = new Map<string, LiveComposer>()

export function registerLiveComposer(place: ComposePlace, composer: LiveComposer): () => void {
  const key = composePlaceKey(place)
  liveComposers.set(key, composer)
  return () => {
    if (liveComposers.get(key) === composer) liveComposers.delete(key)
  }
}

export function hasLiveComposer(place: ComposePlace): boolean {
  return liveComposers.has(composePlaceKey(place))
}

// ── 还没返回的发送和保存 ─────────────────────────────────────────────────

/** 'gone' = 内容已经发出或存成草稿后关闭，撰写到此结束；'kept' = 没成，或存完接着写。 */
export type ComposeWriteOutcome = 'gone' | 'kept'

const writesInFlight = new Map<string, Promise<ComposeWriteOutcome>>()

/** 面板开始发送或保存时登记，返回的函数用来报告结果。 */
export function beginComposeWrite(place: ComposePlace): (outcome: ComposeWriteOutcome) => void {
  const key = composePlaceKey(place)
  let settle!: (outcome: ComposeWriteOutcome) => void
  const write = new Promise<ComposeWriteOutcome>((resolve) => (settle = resolve))
  writesInFlight.set(key, write)
  return (outcome) => {
    if (writesInFlight.get(key) === write) writesInFlight.delete(key)
    settle(outcome)
  }
}

/**
 * 同一封上一个面板发起、还没返回的发送或保存。用户离开又回来时，新面板先等它的结果，
 * 否则会把同样的内容再存一份或再发一次。写新邮件每次都是另一封，不算。
 */
export function composeWriteInFlight(place: ComposePlace): Promise<ComposeWriteOutcome> | null {
  return place.mode === 'new' ? null : (writesInFlight.get(composePlaceKey(place)) ?? null)
}

/** 这封邮件的回复正开着时，原地换成另一种方式。没有开着时返回 false。 */
export function switchLiveComposer(internalId: number, next: ComposeMode): boolean {
  const { open, internalId: current, mode } = useComposeStore.getState()
  if (!open || current !== internalId) return false
  const live = liveComposers.get(composePlaceKey({ mode, internalId }))
  live?.switchMode(next)
  return live !== undefined
}

// ── 能就地打开邮件的页面 ─────────────────────────────────────────────────

let openInPlace: ((internalId: number) => boolean) | null = null

/** 页面自己能显示邮件（今日页的侧边）时登记，放回回复就不用跳去邮件页。`open` 打不开这封时
 *  返回 false，照旧跳转。返回的函数用来注销。 */
export function registerInPlaceEmail(open: (internalId: number) => boolean): () => void {
  openInPlace = open
  return () => {
    if (openInPlace === open) openInPlace = null
  }
}

/** 选中一封邮件并回到邮件页。标签已满、打不开时返回 false（原因由标签那边提示）。 */
export function showEmail(internalId: number, title: string, ctx: ComposeContext): boolean {
  useActiveEmail.getState().setActive(internalId, { navTarget: true, mode: 'open', title })
  if (useActiveEmail.getState().activeInternalId !== internalId) return false
  ctx.showMail()
  return true
}

/**
 * 把内容放回原来的位置。放不回去时返回 false，不动任何东西：那里已经有另一份没存的内容，
 * 或标签已满、打不开那封邮件。
 */
export function reopenCompose(
  place: ComposePlace,
  handoff: ComposeHandoff,
  ctx: ComposeContext
): boolean {
  const live = liveComposers.get(composePlaceKey(place))
  if (live?.isDirty()) {
    // 同一封草稿已经在改了：带他过去。另存会替换掉正在编辑的那一封。
    return place.mode === 'draft-edit' && showEmail(place.internalId, handoff.draft.subject, ctx)
  }

  if (place.mode === 'new') {
    // 写新邮件的浮窗只挂在主窗口；对话弹出窗里放不回去，交给调用方存成草稿。
    if (tabsInert()) return false
    stashComposeHandoff(place, handoff)
    if (live && useComposeNewStore.getState().open) live.remount()
    else useComposeNewStore.getState().openCompose()
    return true
  }

  // 独立窗口整窗就是这一封邮件，没有标签和页面要切。
  const inPlace =
    isOverlayMode(place.mode) && (tabsInert() || openInPlace?.(place.internalId) === true)
  if (!inPlace && !showEmail(place.internalId, handoff.draft.subject, ctx)) return false
  stashComposeHandoff(place, handoff)
  if (!isOverlayMode(place.mode)) {
    live?.remount()
    return true
  }
  const { open, internalId, mode, openCompose } = useComposeStore.getState()
  if (live && open && internalId === place.internalId && mode === place.mode) live.remount()
  else openCompose(place.internalId, place.mode)
  return true
}
