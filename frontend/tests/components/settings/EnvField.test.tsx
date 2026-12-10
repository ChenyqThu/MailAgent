// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { EnvSetResult } from '@shared/api/types'

const envSet = vi.hoisted(() =>
  vi.fn<(patch: Record<string, string | null>) => Promise<EnvSetResult>>()
)
const secrets = vi.hoisted(() => ({
  setSecret: vi.fn<(slot: string, value: string) => Promise<unknown>>(),
  clearSecret: vi.fn<(slot: string) => Promise<unknown>>()
}))
vi.mock('@shared/api/factory', () => ({
  makeMailApi: () => ({ env: { set: envSet, get: vi.fn() }, settings: secrets })
}))

import i18n from '@shared/i18n'
import { EnvField } from '@shared/components/settings/parts/EnvField'
import { EnvSecretField } from '@shared/components/settings/parts/EnvSecretField'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function setEnv(values: Record<string, string>, secretKeys: string[] = []): void {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: { path: '/tmp/.env', exists: true, values, managedKeys: [], secretKeys }
    }
  })
}

const ok = (patch: Record<string, string | null>): EnvSetResult => ({
  ok: true,
  path: '/tmp/.env',
  changedKeys: Object.keys(patch),
  restartRequired: true
})
const failed = (code: 'E_WRITE' | 'E_INVALID_KEY' | 'E_NOT_FOUND'): EnvSetResult => ({
  ok: false,
  path: '/tmp/.env',
  error: { code, message: 'env:set write failed: EACCES' }
})

const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items
const advance = (ms: number): Promise<void> =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

beforeEach(() => {
  vi.useFakeTimers()
  envSet.mockReset().mockImplementation(async (patch) => ok(patch))
  secrets.setSecret.mockReset().mockResolvedValue({})
  secrets.clearSecret.mockReset().mockResolvedValue({})
  useRestartStore.setState({ required: false, changedKeys: [], lastError: null })
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
  vi.useRealTimers()
})

describe('EnvField 文本类字段', () => {
  function renderPort(value = '1143'): HTMLInputElement {
    setEnv({ DAVMAIL_IMAP_PORT: value })
    render(
      <EnvField
        envKey="DAVMAIL_IMAP_PORT"
        control="number"
        format="port"
        min={1}
        max={65535}
        label="IMAP 端口"
      />
    )
    return screen.getByLabelText('IMAP 端口') as HTMLInputElement
  }

  test('Enter 保存；随后失焦不再写第二次；成功显示在行内，不弹提示', async () => {
    const input = renderPort()
    input.focus()
    fireEvent.change(input, { target: { value: '2143' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('保存中…')).toBeTruthy()
    expect(document.activeElement).toBe(input)
    fireEvent.blur(input)
    await advance(0)
    fireEvent.blur(input)
    await advance(0)
    expect(envSet.mock.calls).toEqual([[{ DAVMAIL_IMAP_PORT: '2143' }]])
    expect(screen.getByText('已保存')).toBeTruthy()
    expect(toasts()).toEqual([])
    expect(useRestartStore.getState().changedKeys).toEqual(['DAVMAIL_IMAP_PORT'])

    await advance(1500)
    expect(screen.getByText('已保存').getAttribute('aria-hidden')).toBe('true')
  })

  test('Esc 还原成已保存的值，不写入', async () => {
    const input = renderPort()
    fireEvent.change(input, { target: { value: '9' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('1143')
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).not.toHaveBeenCalled()
  })

  test('输入法选词时的回车不提交', () => {
    const input = renderPort()
    fireEvent.change(input, { target: { value: '2143' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(envSet).not.toHaveBeenCalled()
  })

  test('端口超出范围：不保存，就地说明；改正后能存', async () => {
    const input = renderPort()
    fireEvent.change(input, { target: { value: '70000' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).not.toHaveBeenCalled()
    expect(input.getAttribute('aria-invalid')).toBe('true')
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe('请输入 1–65535 之间的端口号')
    expect(input.getAttribute('aria-describedby')).toBe(alert.id)

    fireEvent.change(input, { target: { value: '7000' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).toHaveBeenCalledWith({ DAVMAIL_IMAP_PORT: '7000' })
  })

  test('数字清空 = 恢复默认值（写空串会让后台服务启动失败）', async () => {
    const input = renderPort()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).toHaveBeenCalledWith({ DAVMAIL_IMAP_PORT: null })
  })

  test('端口字段不写 min / max 也限制在 1–65535', async () => {
    setEnv({ MAILAGENT_API_PORT: '8200' })
    render(<EnvField envKey="MAILAGENT_API_PORT" control="number" format="port" label="端口" />)
    for (const value of ['0', '70000']) {
      fireEvent.change(screen.getByLabelText('端口'), { target: { value } })
      fireEvent.blur(screen.getByLabelText('端口'))
      await advance(0)
      expect(screen.getByRole('alert').textContent).toBe('请输入 1–65535 之间的端口号')
    }
    expect(envSet).not.toHaveBeenCalled()
  })

  test('起始日期清空 = 不按日期过滤，写空值而不是退回默认日期', async () => {
    setEnv({ SYNC_START_DATE: '2026-03-01' })
    render(<EnvField envKey="SYNC_START_DATE" control="date" label="起始日期" />)
    const input = screen.getByLabelText('起始日期')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).toHaveBeenCalledWith({ SYNC_START_DATE: '' })
  })

  test('地址必须带 http(s)://', async () => {
    setEnv({ KOS_MCP_BASE: '' })
    render(<EnvField envKey="KOS_MCP_BASE" control="text" format="url" label="地址" />)
    const input = screen.getByLabelText('地址')
    fireEvent.change(input, { target: { value: 'kos.example.com' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('请输入以 http:// 或 https:// 开头的地址')
    fireEvent.change(input, { target: { value: 'https:kos.example.com' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: ' https://kos.example.com ' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).toHaveBeenCalledWith({ KOS_MCP_BASE: 'https://kos.example.com' })
  })

  test('列表里的中文逗号也算分隔符；没改过就不写', async () => {
    setEnv({ SYNC_MAILBOXES: '收件箱, 发件箱' })
    render(<EnvField envKey="SYNC_MAILBOXES" control="tag-list" label="邮箱" />)
    const input = screen.getByLabelText('邮箱')
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '收件箱，存档' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet).toHaveBeenCalledWith({ SYNC_MAILBOXES: '收件箱,存档' })
  })

  test('写入失败：说人话、错误码只进「复制详情」，填的内容还在', async () => {
    envSet.mockResolvedValue(failed('E_WRITE'))
    const input = renderPort()
    fireEvent.change(input, { target: { value: '2143' } })
    fireEvent.blur(input)
    await advance(0)
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].title).toBe('没能保存「IMAP 端口」')
    expect(toasts()[0].detail).not.toContain('E_WRITE')
    expect(toasts()[0].detail).toContain('原有设置未改动')
    expect(input.value).toBe('2143')
    expect(screen.getByText('保存失败')).toBeTruthy()
  })

  test('接口直接抛错也有提示，字段恢复可用', async () => {
    envSet.mockRejectedValue(new Error('ipc gone'))
    const input = renderPort()
    fireEvent.change(input, { target: { value: '2143' } })
    fireEvent.blur(input)
    await advance(0)
    expect(toasts()[0]?.variant).toBe('error')
    expect(input.readOnly).toBe(false)
  })
})

describe('清除密钥', () => {
  function renderSecret(): { unmount: () => void } {
    setEnv({ NOTION_TOKEN: '***' }, ['NOTION_TOKEN'])
    return render(<EnvField envKey="NOTION_TOKEN" control="password" label="Token" />)
  }
  const placeholder = (): string | null =>
    screen.getByLabelText('Token').getAttribute('placeholder')

  test('键盘可达、带字段名；8 秒后才真正写入', async () => {
    renderSecret()
    const button = screen.getByRole('button', { name: '清除「Token」' })
    expect(button.tabIndex).toBe(0)
    fireEvent.click(button)
    expect(placeholder()).toBe('未设置')
    expect(toasts()[0].title).toBe('已清除「Token」')
    await advance(7_900)
    expect(envSet).not.toHaveBeenCalled()
    await advance(200)
    expect(envSet.mock.calls).toEqual([[{ NOTION_TOKEN: null }]])
    expect(placeholder()).toBe('未设置')
    expect(useRestartStore.getState().changedKeys).toEqual(['NOTION_TOKEN'])
  })

  test('撤销后恢复显示，什么都不写', async () => {
    renderSecret()
    fireEvent.click(screen.getByRole('button', { name: '清除「Token」' }))
    act(() => void undoLatestToast())
    expect(placeholder()).toBe('已设置(留空保持不变)')
    await advance(20_000)
    expect(envSet).not.toHaveBeenCalled()
  })

  test('同一个按钮能就地撤销', async () => {
    renderSecret()
    const button = screen.getByRole('button', { name: '清除「Token」' })
    button.focus()
    fireEvent.click(button)
    expect(document.activeElement?.getAttribute('aria-label')).toBe('撤销清除「Token」')
    fireEvent.click(document.activeElement!)
    expect(placeholder()).toBe('已设置(留空保持不变)')
    await advance(20_000)
    expect(envSet).not.toHaveBeenCalled()
  })

  test('离开这一页时立即提交，并收掉提示', async () => {
    const { unmount } = renderSecret()
    fireEvent.click(screen.getByRole('button', { name: '清除「Token」' }))
    unmount()
    await advance(0)
    expect(envSet.mock.calls).toEqual([[{ NOTION_TOKEN: null }]])
    expect(toasts()).toEqual([])
  })

  test('撤销窗口里填了新密钥：先清掉旧的再写新的，到期不会把新的删掉', async () => {
    renderSecret()
    fireEvent.click(screen.getByRole('button', { name: '清除「Token」' }))
    const input = screen.getByLabelText('Token')
    fireEvent.change(input, { target: { value: 'fake-new' } })
    fireEvent.blur(input)
    await advance(20_000)
    expect(envSet.mock.calls).toEqual([[{ NOTION_TOKEN: null }], [{ NOTION_TOKEN: 'fake-new' }]])
    expect(placeholder()).toBe('已设置(留空保持不变)')
  })

  test('点「显示」或「清除」不让输入框失焦，免得把没填完的内容存进去', async () => {
    renderSecret()
    const input = screen.getByLabelText('Token')
    fireEvent.change(input, { target: { value: 'fake-ha' } })
    const clear = screen.getByRole('button', { name: '清除「Token」' })
    // 返回 false = 默认行为（移走焦点）被拦下。
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: '显示' }))).toBe(false)
    expect(fireEvent.mouseDown(clear)).toBe(false)
    fireEvent.click(clear)
    expect((input as HTMLInputElement).value).toBe('')
    await advance(8_100)
    expect(envSet.mock.calls).toEqual([[{ NOTION_TOKEN: null }]])
  })

  test('清除失败：放回「已设置」并说明', async () => {
    envSet.mockResolvedValue(failed('E_WRITE'))
    renderSecret()
    fireEvent.click(screen.getByRole('button', { name: '清除「Token」' }))
    await advance(8_100)
    expect(placeholder()).toBe('已设置(留空保持不变)')
    expect(toasts().at(-1)?.title).toBe('没能清除「Token」')
  })
})

describe('EnvSecretField（钥匙串和 .env 双写）', () => {
  function renderDual(stored = true): void {
    setEnv(stored ? { LLM_API_KEY: '***' } : {}, ['LLM_API_KEY'])
    render(<EnvSecretField envKey="LLM_API_KEY" keytarSlot="llmApiKey" label="API Key" />)
  }
  const placeholder = (): string | null =>
    screen.getByLabelText('API Key').getAttribute('placeholder')

  test('清除：到期后钥匙串和 .env 一起清', async () => {
    renderDual()
    fireEvent.click(screen.getByRole('button', { name: '清除「API Key」' }))
    expect(secrets.clearSecret).not.toHaveBeenCalled()
    await act(async () => flushDeferredCommits())
    await advance(0)
    expect(secrets.clearSecret.mock.calls).toEqual([['llmApiKey']])
    expect(envSet.mock.calls).toEqual([[{ LLM_API_KEY: null }]])
    expect(placeholder()).toBe('未设置')
  })

  test('钥匙串清不掉时 .env 也不动，字段仍是「已设置」', async () => {
    secrets.clearSecret.mockRejectedValue(new Error('denied'))
    renderDual()
    fireEvent.click(screen.getByRole('button', { name: '清除「API Key」' }))
    await advance(8_100)
    expect(envSet).not.toHaveBeenCalled()
    expect(placeholder()).toBe('已设置(留空保持不变)')
    expect(toasts().at(-1)?.title).toBe('没能清除「API Key」')
  })

  test('保存：.env 写不进去时不碰钥匙串，两处保持一致', async () => {
    envSet.mockResolvedValue(failed('E_WRITE'))
    renderDual(false)
    const input = screen.getByLabelText('API Key')
    fireEvent.change(input, { target: { value: 'fake-key' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await advance(0)
    expect(secrets.setSecret).not.toHaveBeenCalled()
    expect(toasts()[0].title).toBe('没能保存「API Key」')
    expect(JSON.stringify(toasts())).not.toContain('fake-key')
  })

  test('保存成功两处都写，行内显示「已保存」', async () => {
    renderDual(false)
    const input = screen.getByLabelText('API Key')
    fireEvent.change(input, { target: { value: 'fake-key' } })
    fireEvent.blur(input)
    await advance(0)
    expect(envSet.mock.calls).toEqual([[{ LLM_API_KEY: 'fake-key' }]])
    expect(secrets.setSecret.mock.calls).toEqual([['llmApiKey', 'fake-key']])
    expect(screen.getByText('已保存')).toBeTruthy()
    expect(toasts()).toEqual([])
  })
})
