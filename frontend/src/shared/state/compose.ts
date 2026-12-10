// Compose panel visibility + target state.
//
// ComposePanel overlays the email detail column (reply / reply-all / forward).
// State lives in zustand (not EmailDetail local state) so an ESC handler /
// the toolbar split-button can open/close it without prop drilling, mirroring
// ai-chat-panel.ts. Only one composer is open at a time per window.

import { create } from 'zustand'

import type { ComposeMode } from '@shared/api/types'

import { useComposeNewStore } from './compose-new'

interface ComposeStore {
  open: boolean
  /** The source email being replied to / forwarded. null when closed. */
  internalId: number | null
  mode: ComposeMode
  /** 顺着列表翻到这封邮件时自动重开的，用户还没碰过：不抢焦点，J/K 也可以接着翻过去。 */
  passingBy: boolean
  /** Open the composer for a given source email + mode. */
  openCompose(internalId: number, mode: ComposeMode, opts?: { passingBy?: boolean }): void
  /** Close the composer (discard / send success / ESC). */
  closeCompose(): void
}

export const useComposeStore = create<ComposeStore>((set) => ({
  open: false,
  internalId: null,
  mode: 'reply',
  passingBy: false,
  openCompose(internalId, mode, opts) {
    set({ open: true, internalId, mode, passingBy: opts?.passingBy === true })
  },
  closeCompose() {
    set({ open: false, internalId: null })
  }
}))

/** Module-level helper for non-React callers (keymap / toolbar). */
export function openCompose(internalId: number, mode: ComposeMode): void {
  useComposeStore.getState().openCompose(internalId, mode)
}

export function closeCompose(): void {
  useComposeStore.getState().closeCompose()
}

// 草稿编辑不经过上面的 store，由面板挂载期间登记。
const draftEditors = new Set<(walking: boolean) => boolean>()

/** `inUse`：有没保存的改动，或焦点在面板里。只是用 J/K 翻看草稿时不算，翻页要能继续。
 *  `walking` 同 isComposerActive。 */
export function registerDraftEditor(inUse: (walking: boolean) => boolean): () => void {
  draftEditors.add(inUse)
  return () => {
    draftEditors.delete(inUse)
  }
}

/** 用户正在写信：作用于背后邮件列表的单键（J/K/S/U/E/X/R…）这时都要停用。
 *  `walking`：按的是 J/K 时传 true，顺着列表翻到、还没碰过的草稿和回复不算，否则会卡在那一封上。 */
export function isComposerActive({ walking = false }: { walking?: boolean } = {}): boolean {
  const { open, passingBy } = useComposeStore.getState()
  if ((open && !(walking && passingBy)) || useComposeNewStore.getState().open) return true
  return [...draftEditors].some((inUse) => inUse(walking))
}
