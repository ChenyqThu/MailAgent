// @vitest-environment happy-dom
//
// 托盘弹窗的「需要我」分段：分段切换、状态句、读取失败、tray:opened 的焦点载荷、
// 安全线 S1（弹窗的新模块不发写请求）和 S3（卡片文字按字面显示）。
// 原有内容在「动态」分段里的行为由 tests/components/TrayPopoverApp.test.tsx 守着。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { __resetShortcutBus } from '../../../src/shared/hooks/useShortcut'
import i18n from '../../../src/shared/i18n'
import { useToastStore } from '../../../src/shared/state/toast'
import { approveChatDto, reminderDto, reviewDto } from '../../shared/decisions/fixtures'
import {
  installBackend,
  installIpc,
  removeIpc,
  type FakeBackend,
  type FakeIpc
} from './trayHarness'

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

let ipc: FakeIpc
let backend: FakeBackend

beforeEach(() => {
  __resetShortcutBus()
  useToastStore.setState({ items: [] })
  davmailHealth.mockResolvedValue({ enabled: true, level: 'ok' })
  todayGet.mockResolvedValue({ reply: [], nextHardPoint: null })
  listNotifications.mockResolvedValue({ items: [] })
  ipc = installIpc()
  backend = installBackend()
})

afterEach(() => {
  cleanup()
  removeIpc()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  __resetShortcutBus()
})

const status = (): HTMLElement =>
  screen.getByTestId('tray-needs-me').querySelector('[role="status"]')!

describe('分段切换', () => {
  test('缺省停在「需要我」；切到「动态」看到原有内容；每次打开回到「需要我」', async () => {
    render(<TrayRoot />)
    expect(screen.getByRole('tab', { name: '需要我' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('tray-needs-me')).toBeTruthy()
    expect(screen.queryByRole('tab', { name: /待回复邮件/ })).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '动态' }))
    expect(screen.queryByTestId('tray-needs-me')).toBeNull()
    expect(await screen.findByRole('tab', { name: /待回复邮件/ })).toBeTruthy()
    expect(screen.getByPlaceholderText('让 AI 查信、总结或交办…')).toBeTruthy()

    act(() => ipc.open())
    expect(screen.getByRole('tab', { name: '需要我' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('tray-needs-me')).toBeTruthy()
  })

  test('方向键在两段之间移动并选中，Tab 只停在当前段', () => {
    render(<TrayRoot />)
    const needsMe = screen.getByRole('tab', { name: '需要我' })
    const feed = screen.getByRole('tab', { name: '动态' })
    expect(needsMe.tabIndex).toBe(0)
    expect(feed.tabIndex).toBe(-1)

    needsMe.focus()
    fireEvent.keyDown(needsMe, { key: 'ArrowRight' })
    expect(feed.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(feed)
    expect(feed.tabIndex).toBe(0)

    fireEvent.keyDown(feed, { key: 'ArrowLeft' })
    expect(needsMe.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(needsMe)
  })
})

describe('状态句', () => {
  test('有等我的卡：说几件事需要我，即使助手也在做事', async () => {
    backend.setDecisions([reviewDto, reminderDto])
    backend.setRunning(3)
    render(<TrayRoot />)
    await waitFor(() => expect(status().textContent).toBe('2 件事需要我'))
    await screen.findByTestId('tray-deck')
    expect(screen.getAllByText('2 件事需要我')).toHaveLength(1)
  })

  test('没有等我的卡、助手在做事：说助手正在做几件事', async () => {
    backend.setRunning(3)
    render(<TrayRoot />)
    await waitFor(() => expect(status().textContent).toBe('助手正在做 3 件事'))
  })

  test('第一次读取还没回来：不说没有事情在等', async () => {
    render(<TrayRoot />)
    expect(status().textContent).toBe('正在读取…')
    await waitFor(() => expect(status().textContent).toBe('没有事情在等'))
  })

  test('「需要我」为 0、「正在做」还在读：说正在读取，不说没有事情在等', async () => {
    const release = backend.holdRunning()
    render(<TrayRoot />)
    await waitFor(() => expect(backend.fetch.mock.calls.length).toBeGreaterThan(0))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(status().textContent).toBe('正在读取…')
    release()
    await waitFor(() => expect(status().textContent).toBe('没有事情在等'))
  })

  test('「需要我」为 0、「正在做」读失败：说读不到，不说没有事情在等', async () => {
    backend.failRunning(true)
    render(<TrayRoot />)
    await waitFor(() => expect(status().textContent).toBe('读不到需要我的事'), { timeout: 4000 })
  })

  test('「需要我」大于 0：「正在做」读失败或还在读，照常说几件事需要我', async () => {
    backend.setDecisions([reviewDto, reminderDto])
    backend.failRunning(true)
    render(<TrayRoot />)
    await waitFor(() => expect(status().textContent).toBe('2 件事需要我'))
    // 「正在做」重试一次后才进入失败态：等它两次都请求完，再确认状态句没有被盖掉
    const runningCalls = (): number =>
      backend.fetch.mock.calls.filter(([input]) =>
        String(input).includes('/matters/item-dispatches')
      ).length
    await waitFor(() => expect(runningCalls()).toBeGreaterThanOrEqual(2), { timeout: 4000 })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(status().textContent).toBe('2 件事需要我')
  })

  test('都没有：说没有事情在等', async () => {
    render(<TrayRoot />)
    await waitFor(() => expect(status().textContent).toBe('没有事情在等'))
  })

  test('决策读不到：说读不到，不说没有事情在等；重试后恢复', async () => {
    backend.failDecisions(true)
    render(<TrayRoot />)
    await waitFor(() => expect(status().textContent).toBe('读不到需要我的事'), { timeout: 4000 })
    expect(screen.queryByText('没有事情在等')).toBeNull()

    backend.failDecisions(false)
    backend.setDecisions([reviewDto])
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(status().textContent).toBe('1 件事需要我'))
  })

  test('状态句下面留了一个空的挂载位', () => {
    render(<TrayRoot />)
    const slot = screen.getByTestId('tray-needs-me-slot')
    expect(slot.childElementCount).toBe(0)
    expect(status().compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('tray:opened 的焦点', () => {
  test('没有载荷：焦点进牌堆', async () => {
    backend.setDecisions([reviewDto])
    render(<TrayRoot />)
    await waitFor(() => expect(document.querySelector('[data-deck]')).not.toBeNull())
    act(() => ipc.open())
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-deck]')))
  })

  test("focus 为 'quick-add'：焦点进快速添加的输入框", async () => {
    backend.setDecisions([reviewDto])
    render(<TrayRoot />)
    await waitFor(() => expect(document.querySelector('[data-deck]')).not.toBeNull())
    act(() => ipc.open({ focus: 'quick-add' }))
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: i18n.t('assistant.quickAdd.inputLabel') })
      )
    )
  })

  test('牌堆还没读回来就打开：读回来后焦点进牌堆；之后新到的内容不再抢焦点', async () => {
    render(<TrayRoot />)
    act(() => ipc.open())
    backend.setDecisions([reviewDto])
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-deck]')))

    const input = screen.getByRole('textbox')
    input.focus()
    backend.setDecisions([reviewDto, reminderDto])
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(document.activeElement).toBe(input)
  })
})

describe('S3：卡片文字按字面显示', () => {
  test('标题里带 Markdown、链接、<img> 的批准卡：整串当文本，不出现链接、图片、粗体元素', async () => {
    const title = '**加粗** [点我](https://evil.example.test/x) <img src="x" onerror="alert(1)">'
    backend.setDecisions([
      { ...approveChatDto, approve: { ...approveChatDto.approve!, session_title: title } }
    ])
    render(<TrayRoot />)
    const deck = await screen.findByTestId('tray-deck')
    await waitFor(() => expect(deck.textContent).toContain(title))
    expect(deck.querySelector('img, a, strong, b, em')).toBeNull()
    expect(deck.querySelector('[src], [href]')).toBeNull()
  })
})

describe('S1：弹窗的新模块不发写请求', () => {
  test('渲染、读取、切换分段期间没有任何非 GET 请求', async () => {
    backend.setDecisions([reviewDto])
    render(<TrayRoot />)
    await waitFor(() => expect(document.querySelector('[data-deck]')).not.toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: '动态' }))
    fireEvent.click(screen.getByRole('tab', { name: '需要我' }))
    expect(backend.writes()).toEqual([])
  })

  test('新模块的源码里没有直接发请求的写法', () => {
    const dir = resolve(__dirname, '../../../src/electron/renderer/tray')
    for (const file of [
      'trayActions.ts',
      'TrayNeedsMe.tsx',
      'TraySegmentSwitch.tsx',
      'TrayRoot.tsx'
    ]) {
      const source = readFileSync(resolve(dir, file), 'utf8')
      expect(source, file).not.toMatch(/\bfetch\s*\(|\brequest\s*[(<]|axios|XMLHttpRequest/)
      expect(source, file).not.toMatch(
        /api\.\w*(accept|reject|resolve|dismiss|snooze|answer)\w*\(/i
      )
    }
  })

  test('唯一的出口是 tray:action', () => {
    const source = readFileSync(
      resolve(__dirname, '../../../src/electron/renderer/tray/trayActions.ts'),
      'utf8'
    )
    const channels = [...source.matchAll(/invoke\(\s*'([^']+)'/g)].map((m) => m[1])
    expect(channels).toEqual(['tray:action'])
  })
})
