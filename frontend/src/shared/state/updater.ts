// Sprint 8 §2.2 — renderer-side mirror of the main-process updater state.
//
// Subscribes to `updater:event` broadcast (via `useMailApi().updater.onEvent`)
// at mount, hydrates from `updater:status` synchronously, and exposes the
// store via zustand. UI components consume `useUpdater()` (a selector hook
// over the same store) the same way they consume `useMailbox()`.

import { create } from 'zustand'

import type { UpdaterStatus, UpdaterState } from '@shared/api/types'

interface UpdaterStore {
  status: UpdaterStatus
  setStatus: (next: UpdaterStatus) => void
}

const INITIAL: UpdaterStatus = {
  state: 'idle',
  // Auto-update §2 — proactive behaviors gate on `enabled` (master flag on +
  // not dev-disabled + updater bound). Seeds false so the banner / unsigned
  // notice stay correct before the first updater:status hydrate.
  enabled: false,
  currentVersion: '0.0.0',
  latestVersion: null,
  downloadPercent: null,
  message: null,
  updatedAt: 0
}

export const useUpdaterStore = create<UpdaterStore>((set) => ({
  status: INITIAL,
  setStatus: (next) => set({ status: next })
}))

export function setUpdaterStatus(next: UpdaterStatus): void {
  useUpdaterStore.getState().setStatus(next)
}

/** 状态对应的文案键。三个状态的键名和状态串不同，直接拼会把原始状态串显示出来。 */
export function updaterStateLabelKey(state: UpdaterState): string {
  const name =
    state === 'not-available'
      ? 'upToDate'
      : state === 'downloaded'
        ? 'readyToInstall'
        : state === 'dev-disabled'
          ? 'devDisabled'
          : state
  return `settings.update.${name}`
}

export type { UpdaterState, UpdaterStatus }
