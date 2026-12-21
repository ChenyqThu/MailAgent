// @vitest-environment happy-dom
//
// 托盘弹窗里的补课行（阶段 5 契约 3.8）：挂在状态句下面的挂载位；「逐张看」把焦点移进紧凑牌堆
// 且不标记已看；「知道了」调接口后整行消失。

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { useToastStore } from '../../../src/shared/state/toast'
import { reviewDto } from '../../shared/decisions/fixtures'
import { installBackend, installIpc, removeIpc, type FakeBackend } from './trayHarness'

const davmailHealth = vi.fn()
const todayGet = vi.fn()
const listNotifications = vi.fn()

vi.mock('@shared/api/ElectronApi', () => ({
  ElectronApi: class {
    admin = { davmailHealth }
    today = { get: todayGet }
  }
}))
vi.mock('@shared/api/notifications', () => ({
  createNotificationsApi: () => ({ list: listNotifications, snooze: vi.fn() })
}))
vi.mock('@shared/state/appearance', () => ({ bootAppearance: () => {} }))

const { default: TrayRoot } = await import('../../../src/electron/renderer/tray/TrayRoot')
await i18n.changeLanguage('zh-CN')

let backend: FakeBackend
let hasCatchUp: boolean
const seenCalls: string[] = []

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
}

beforeEach(() => {
  __resetShortcutBus()
  useToastStore.setState({ items: [] })
  davmailHealth.mockResolvedValue({ enabled: true, level: 'ok' })
  todayGet.mockResolvedValue({ reply: [], nextHardPoint: null })
  listNotifications.mockResolvedValue({ items: [] })
  installIpc()
  backend = installBackend()
  backend.setDecisions([reviewDto])
  hasCatchUp = true
  seenCalls.length = 0
  const inner = backend.fetch
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/assistant/ambient'))
        return json({
          status: 'success',
          data: {
            needs_me: 1,
            working: 0,
            presence: 'at_desk',
            catch_up: hasCatchUp ? { from_ms: 1, to_ms: 2, new_count: 4 } : null,
            generated_at_ms: 3
          }
        })
      if (path.endsWith('/assistant/catch-up/seen')) {
        seenCalls.push(path)
        hasCatchUp = false
        return json({ status: 'success', data: { ok: true } })
      }
      return inner(input, init)
    })
  )
})

afterEach(() => {
  cleanup()
  removeIpc()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('托盘弹窗的补课行', () => {
  test('挂在状态句下面的挂载位里，显示件数', async () => {
    render(<TrayRoot />)
    const note = await screen.findByTestId('catch-up-note')
    expect(screen.getByTestId('tray-needs-me-slot').contains(note)).toBe(true)
    expect(note.textContent).toContain('离开期间的 4 件新事')
  })

  test('「逐张看」把焦点移进牌堆，不标记已看，整行仍在', async () => {
    render(<TrayRoot />)
    await waitFor(() => expect(document.querySelector('[data-deck]')).not.toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: '逐张看' }))
    expect(document.activeElement).toBe(document.querySelector('[data-deck]'))
    expect(seenCalls).toEqual([])
    expect(screen.getByTestId('catch-up-note')).toBeTruthy()
  })

  test('「知道了」调接口，整行消失', async () => {
    render(<TrayRoot />)
    fireEvent.click(await screen.findByRole('button', { name: '知道了' }))
    await waitFor(() => expect(seenCalls).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('catch-up-note')).toBeNull())
  })
})
