// @vitest-environment happy-dom

import { useEffect, useRef } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { InspectorProvider } from '@shared/assistant/inspector/InspectorProvider'
import { useSessionInspector } from '@shared/assistant/inspector/inspectorContext'
import type { SessionWorkspaceSnapshot } from '@shared/assistant/inspector/deriveSessionWorkspace'
import { formatSessionTranscriptMarkdown } from '@shared/assistant/formatSessionMarkdown'
import { AgentChatHeaderBar } from '@shared/components/agents/AgentChatHeaderBar'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { getShortcutById } from '@shared/keymap'

await i18n.changeLanguage('en-US')

beforeAll(() => {
  for (const key of ['ResizeObserver', 'IntersectionObserver'] as const) {
    if (!(key in globalThis)) {
      ;(globalThis as Record<string, unknown>)[key] = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
        takeRecords(): [] {
          return []
        }
      }
    }
  }
})

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

function SeedSnapshot({ snapshot }: { readonly snapshot: SessionWorkspaceSnapshot }): null {
  const inspector = useSessionInspector()
  const publish = inspector?.publishSnapshot
  useEffect(() => {
    publish?.(snapshot)
  }, [publish, snapshot])
  return null
}

const ARTIFACT_SNAPSHOT: SessionWorkspaceSnapshot = {
  artifacts: [{ id: 'html:1', kind: 'html', title: 'compare.html', isHtml: true }],
  sources: { explicit: [], consulted: [] },
  links: [],
  skills: [],
  connectorsUsed: [],
  totalItems: 1
}

/** 在「更多」菜单里选一项。菜单项的名字后面跟着键位。 */
const openMore = (): void => void fireEvent.click(screen.getByRole('button', { name: 'More' }))
const item = (name: string): HTMLElement =>
  screen.getByRole('menuitem', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) })
const pick = (name: string): void => {
  openMore()
  fireEvent.click(item(name))
}

describe('AgentChatHeaderBar & formatSessionTranscriptMarkdown', () => {
  test('three icons on the right; everything else is in the more menu', () => {
    const callbacks = {
      onNew: vi.fn(),
      onShare: vi.fn(),
      onToggleBrowser: vi.fn(),
      onTogglePin: vi.fn(),
      onToggleStar: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(),
      onRestore: vi.fn(),
      onDelete: vi.fn()
    }

    const { rerender } = render(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <AgentChatHeaderBar
          sessionId={10}
          sessionTitle="Architecture Sync"
          isPinned={false}
          isStarred={false}
          isArchived={false}
          browserOpen={false}
          browserActive={false}
          {...callbacks}
        />
      </InspectorProvider>
    )

    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Browser',
      `${i18n.t('chat.inspector.toggle')} (0)`,
      'More'
    ])

    pick('New chat')
    pick(i18n.t('agentView.share'))
    fireEvent.click(screen.getByRole('button', { name: 'Browser' }))
    pick('Pin')
    pick(i18n.t('agentView.star'))

    expect(callbacks.onNew).toHaveBeenCalledTimes(1)
    expect(callbacks.onShare).toHaveBeenCalledTimes(1)
    expect(callbacks.onToggleBrowser).toHaveBeenCalledTimes(1)
    expect(callbacks.onTogglePin).toHaveBeenCalledTimes(1)
    expect(callbacks.onToggleStar).toHaveBeenCalledTimes(1)

    rerender(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <SeedSnapshot snapshot={ARTIFACT_SNAPSHOT} />
        <AgentChatHeaderBar
          sessionId={10}
          sessionTitle="Architecture Sync"
          isPinned={false}
          isStarred={false}
          isArchived={false}
          browserOpen={false}
          browserActive={false}
          {...callbacks}
        />
      </InspectorProvider>
    )

    const toggleBtn = screen.getByTestId('inspector-toggle-pill')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggleBtn)
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')

    // More menu exposes Rename, Archive, Delete
    pick('Archive')
    expect(callbacks.onArchive).toHaveBeenCalledTimes(1)

    pick('Delete chat')
    expect(callbacks.onDelete).toHaveBeenCalledTimes(1)

    // Rename in place
    pick('Rename')
    const input = screen.getByLabelText('Rename') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Updated Title' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(callbacks.onRename).toHaveBeenCalledWith('Updated Title')
  })

  test('more menu shows the shortcuts; copy says what it does', () => {
    render(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <AgentChatHeaderBar
          sessionId={10}
          sessionTitle="Architecture Sync"
          isPinned={false}
          isStarred={false}
          isArchived={false}
          browserOpen={false}
          browserActive={false}
          onNew={vi.fn()}
          onShare={vi.fn()}
          onToggleBrowser={vi.fn()}
          onToggleStar={vi.fn()}
          onTogglePin={vi.fn()}
          onRename={vi.fn()}
          onArchive={vi.fn()}
          onRestore={vi.fn()}
          onDelete={vi.fn()}
        />
      </InspectorProvider>
    )
    openMore()
    expect(i18n.t('agentView.share')).toMatch(/copy/i)
    expect(item(i18n.t('agentView.share'))).toBeTruthy()
    for (const [name, id] of [
      ['Rename', 'chatRename'],
      ['Archive', 'chatArchive'],
      ['Delete chat', 'chatDelete']
    ] as const) {
      expect(item(name).textContent).toContain(shortcutDisplay(id))
    }
  })

  test('P / E / F2 / ⌫ act on the open chat while focus is in the conversation, not in an input', () => {
    const callbacks = {
      onTogglePin: vi.fn(),
      onArchive: vi.fn(),
      onRestore: vi.fn(),
      onDelete: vi.fn()
    }
    function Harness(): React.JSX.Element {
      const panelRef = useRef<HTMLDivElement>(null)
      return (
        <div>
          <button type="button">outside</button>
          <div ref={panelRef} tabIndex={-1} data-testid="chat-panel">
            <AgentChatHeaderBar
              sessionId={10}
              sessionTitle="Architecture Sync"
              isPinned={false}
              isStarred={false}
              isArchived={false}
              browserOpen={false}
              browserActive={false}
              panelRef={panelRef}
              onNew={vi.fn()}
              onShare={vi.fn()}
              onToggleBrowser={vi.fn()}
              onToggleStar={vi.fn()}
              onRename={vi.fn()}
              {...callbacks}
            />
            <textarea aria-label="composer" />
          </div>
        </div>
      )
    }
    render(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <Harness />
      </InspectorProvider>
    )
    const panel = screen.getByTestId('chat-panel')
    panel.focus()
    fireEvent.keyDown(panel, { key: 'p' })
    fireEvent.keyDown(panel, { key: 'e' })
    fireEvent.keyDown(panel, { key: 'Backspace' })
    expect(callbacks.onTogglePin).toHaveBeenCalledTimes(1)
    expect(callbacks.onArchive).toHaveBeenCalledTimes(1)
    expect(callbacks.onDelete).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(panel, { key: 'F2' })
    expect((screen.getByLabelText('Rename') as HTMLInputElement) === document.activeElement).toBe(
      true
    )
    fireEvent.keyDown(screen.getByLabelText('Rename'), { key: 'Escape' })

    // 输入框里是打字；焦点在对话外面时不归这里管。
    const composer = screen.getByLabelText('composer')
    composer.focus()
    fireEvent.keyDown(composer, { key: 'p' })
    const outside = screen.getByRole('button', { name: 'outside' })
    outside.focus()
    fireEvent.keyDown(outside, { key: 'e' })
    expect(callbacks.onTogglePin).toHaveBeenCalledTimes(1)
    expect(callbacks.onArchive).toHaveBeenCalledTimes(1)
  })

  test('focus on a pending approval card: ⌫ / E / P do not act on the whole chat', () => {
    const callbacks = { onTogglePin: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn() }
    function Harness(): React.JSX.Element {
      const panelRef = useRef<HTMLDivElement>(null)
      return (
        <div ref={panelRef} tabIndex={-1}>
          <AgentChatHeaderBar
            sessionId={10}
            sessionTitle="Architecture Sync"
            isPinned={false}
            isStarred={false}
            isArchived={false}
            browserOpen={false}
            browserActive={false}
            panelRef={panelRef}
            onNew={vi.fn()}
            onShare={vi.fn()}
            onToggleBrowser={vi.fn()}
            onToggleStar={vi.fn()}
            onRename={vi.fn()}
            onRestore={vi.fn()}
            {...callbacks}
          />
          {/* 待批准卡出现时会自己拿焦点；它的拒绝键是 ⌘⌫。 */}
          <div data-approval-card="true" role="group" tabIndex={-1} data-testid="card">
            <button type="button">Approve</button>
          </div>
        </div>
      )
    }
    render(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <Harness />
      </InspectorProvider>
    )
    const card = screen.getByTestId('card')
    card.focus()
    fireEvent.keyDown(card, { key: 'Backspace' })
    fireEvent.keyDown(card, { key: 'e' })
    const approve = screen.getByRole('button', { name: 'Approve' })
    approve.focus()
    fireEvent.keyDown(approve, { key: 'p' })
    expect(callbacks.onDelete).not.toHaveBeenCalled()
    expect(callbacks.onArchive).not.toHaveBeenCalled()
    expect(callbacks.onTogglePin).not.toHaveBeenCalled()
  })

  test('header and more menu show the chat-scoped keys', () => {
    render(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <AgentChatHeaderBar
          sessionId={10}
          sessionTitle="Architecture Sync"
          isPinned={false}
          isStarred={false}
          isArchived={false}
          browserOpen={false}
          browserActive={false}
          onNew={vi.fn()}
          onShare={vi.fn()}
          onToggleBrowser={vi.fn()}
          onToggleStar={vi.fn()}
          onTogglePin={vi.fn()}
          onRename={vi.fn()}
          onArchive={vi.fn()}
          onRestore={vi.fn()}
          onDelete={vi.fn()}
        />
      </InspectorProvider>
    )
    openMore()
    expect(item('Delete chat').textContent).toContain(shortcutDisplay('chatDelete'))
    expect(getShortcutById('chatDelete')?.scope).toBe('chat')
  })

  test('archived chat: no pin in the menu, restore takes the place of archive', () => {
    const onRestore = vi.fn()
    const onTogglePin = vi.fn()
    render(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <AgentChatHeaderBar
          sessionId={10}
          sessionTitle="Architecture Sync"
          isPinned={false}
          isStarred={false}
          isArchived
          browserOpen={false}
          browserActive={false}
          onNew={vi.fn()}
          onShare={vi.fn()}
          onToggleBrowser={vi.fn()}
          onToggleStar={vi.fn()}
          onTogglePin={onTogglePin}
          onRename={vi.fn()}
          onArchive={vi.fn()}
          onRestore={onRestore}
          onDelete={vi.fn()}
        />
      </InspectorProvider>
    )
    openMore()
    expect(screen.queryByRole('menuitem', { name: /^Pin/ })).toBeNull()
    fireEvent.click(item('Restore'))
    expect(onRestore).toHaveBeenCalledTimes(1)
    expect(onTogglePin).not.toHaveBeenCalled()
  })

  test('输入法组词时的回车不提交改名，Esc 不放弃改名', () => {
    const onRename = vi.fn()
    render(
      <InspectorProvider sessionKey="s:10" autoOpenWhenPopulated={false}>
        <AgentChatHeaderBar
          sessionId={10}
          sessionTitle="Architecture Sync"
          isPinned={false}
          isStarred={false}
          isArchived={false}
          browserOpen={false}
          browserActive={false}
          onNew={vi.fn()}
          onShare={vi.fn()}
          onToggleBrowser={vi.fn()}
          onToggleStar={vi.fn()}
          onTogglePin={vi.fn()}
          onRename={onRename}
          onArchive={vi.fn()}
          onRestore={vi.fn()}
          onDelete={vi.fn()}
        />
      </InspectorProvider>
    )
    pick('Rename')
    const input = screen.getByLabelText(i18n.t('agentView.rename')) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'jia gou' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true, keyCode: 229 })
    expect(onRename).not.toHaveBeenCalled()
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe('jia gou')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onRename).toHaveBeenCalledTimes(1)
  })

  test('formatSessionTranscriptMarkdown skips system/tool noise and reads ui_message_json text', () => {
    const md = formatSessionTranscriptMarkdown('Design Review', [
      { role: 'system', content: 'compact marker', ui_message_json: null },
      { role: 'user', content: 'Fallback', ui_message_json: null },
      {
        role: 'assistant',
        content: 'Raw content',
        ui_message_json: JSON.stringify({
          role: 'assistant',
          parts: [
            { type: 'reasoning', text: 'internal reasoning' },
            { type: 'text', text: 'Clear answer here.' }
          ]
        })
      }
    ])

    expect(md).toContain('# Design Review')
    expect(md).toContain('## User\n\nFallback')
    expect(md).toContain('## Assistant\n\nClear answer here.')
    expect(md).not.toContain('compact marker')
  })
})
