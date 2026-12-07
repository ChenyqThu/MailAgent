// assistant-modal P0 / S3 — the useAIChatPanel three-mode state (mode / cached dock mode /
// openChatModal·hideChatModal / pendingAgentSessionId slot). The MAILAGENT_ASSISTANT_MODAL
// surface flag was GA'd and removed in S3 (the modal is the only email-panel shell); the modal
// state stays orthogonal to the `visible`/`toggle` slot.
//
// localStorage: memory-backed stub, mirroring tests/shared/auto-title-settings.test.ts /
// active-email.test.ts. A happy-dom annotation does NOT provide a working localStorage here:
// Node 22+ ships an experimental `localStorage` global that evaluates to `undefined` without
// --localstorage-file, and vitest's global injection skips window keys already present on the
// node global — so the bare `localStorage` stayed undefined and `.getItem` threw. The store's
// module-init reads are typeof-guarded (ai-chat-panel.ts), so the hoisted static imports below
// evaluating before the stub are safe.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  useAIChatPanel,
  openChatModal,
  hideChatModal,
  requestOpenAgentSession
} from '../../../src/shared/state/ai-chat-panel'

const memory: Record<string, string> = {}
const localStorageStub = {
  getItem: (k: string) => (k in memory ? memory[k] : null),
  setItem: (k: string, v: string) => {
    memory[k] = v
  },
  removeItem: (k: string) => {
    delete memory[k]
  },
  clear: () => {
    for (const k of Object.keys(memory)) delete memory[k]
  }
}
vi.stubGlobal('localStorage', localStorageStub)

beforeEach(() => {
  vi.stubGlobal('localStorage', localStorageStub)
})

afterEach(() => {
  vi.unstubAllEnvs()
  localStorageStub.clear()
  vi.unstubAllGlobals()
  // Reset the singleton store between tests (zustand persists across the module's lifetime).
  useAIChatPanel.setState({
    visible: false,
    mode: 'floating',
    pendingAgentSessionId: null,
    pendingTabSession: null
  })
})

describe('useAIChatPanel — assistant-modal three-mode state', () => {
  test('mode defaults to floating', () => {
    expect(useAIChatPanel.getState().mode).toBe('floating')
  })

  test('setMode persists the dock mode to localStorage', () => {
    useAIChatPanel.getState().setMode('sidebar')
    expect(useAIChatPanel.getState().mode).toBe('sidebar')
    expect(localStorage.getItem('mailagent.chat.dockMode')).toBe('sidebar')
    useAIChatPanel.getState().setMode('floating')
    expect(localStorage.getItem('mailagent.chat.dockMode')).toBe('floating')
  })

  test('openChatModal expands; hideChatModal minimises — mode preserved across both', () => {
    useAIChatPanel.getState().setMode('sidebar')
    openChatModal()
    expect(useAIChatPanel.getState().visible).toBe(true)
    expect(useAIChatPanel.getState().mode).toBe('sidebar') // open keeps the cached mode
    hideChatModal()
    expect(useAIChatPanel.getState().visible).toBe(false)
    expect(useAIChatPanel.getState().mode).toBe('sidebar') // minimise keeps the mode → next open restores it
  })

  test('pendingAgentSessionId slot: request parks the id, consume clears it', () => {
    requestOpenAgentSession(42)
    expect(useAIChatPanel.getState().pendingAgentSessionId).toBe(42)
    useAIChatPanel.getState().consumeOpenAgentSession()
    expect(useAIChatPanel.getState().pendingAgentSessionId).toBeNull()
  })

  test('09-02 pendingTabSession slot: nonce 递增；consume 只清自己那一条，不吞后来的请求', () => {
    const s = useAIChatPanel.getState()
    s.requestTabSession(7)
    expect(useAIChatPanel.getState().pendingTabSession).toEqual({ sessionId: 7, nonce: 1 })
    // 派发落地前又点了一次（这回是个没绑定的标签）
    s.requestTabSession(null)
    expect(useAIChatPanel.getState().pendingTabSession).toEqual({ sessionId: null, nonce: 2 })
    s.consumeTabSession(1)
    expect(useAIChatPanel.getState().pendingTabSession?.nonce).toBe(2)
    s.consumeTabSession(2)
    expect(useAIChatPanel.getState().pendingTabSession).toBeNull()
  })

  test('legacy visible/toggle stays orthogonal to mode (no regression)', () => {
    useAIChatPanel.getState().setVisible(true)
    expect(useAIChatPanel.getState().visible).toBe(true)
    expect(useAIChatPanel.getState().mode).toBe('floating') // mode untouched by the legacy path
    useAIChatPanel.getState().toggle()
    expect(useAIChatPanel.getState().visible).toBe(false)
    expect(useAIChatPanel.getState().mode).toBe('floating')
  })
})
