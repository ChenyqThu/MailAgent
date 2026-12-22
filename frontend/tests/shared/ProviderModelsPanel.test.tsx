// @vitest-environment happy-dom
//
// 设置-AI「模型服务」区的 per-provider 模型面板 —— 09-02 接上模型元数据目录。
//
// 盯两件事：
//   ① `capabilities_json` 为 NULL 的行（真实机器上几乎全是）也能显示能力 chip 与上下文，
//      数据来自 models.dev 目录快照，与 composer 选择器同一个 `composeComposerModelOption`。
//   ② 🔴 目录值只进**只读位**（chip + placeholder），绝不进 Input 的 value —— 进了 value
//      就会被 blur 当成用户手填值 PUT 回 DB，把一个猜测变成事实。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

import type { LlmProviderModel } from '../../src/shared/hooks/useLlmProviders'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('@shared/state/toast', () => ({ toastError: vi.fn() }))

const { models, upsert } = vi.hoisted(() => ({
  models: { rows: [] as unknown[], error: null as unknown, refetch: () => {} },
  upsert: vi.fn(async () => ({}))
}))
vi.mock('@shared/hooks/useLlmProviders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/hooks/useLlmProviders')>()),
  upsertLlmProviderModel: upsert,
  useLlmProviderModels: () => ({
    models: models.rows,
    isLoading: false,
    isError: models.error !== null,
    error: models.error,
    refetch: models.refetch
  })
}))

import { ProviderModelsPanel } from '../../src/shared/components/settings/providers/ProviderModelsPanel'

function row(partial: Partial<LlmProviderModel> & { id: string }): LlmProviderModel {
  return {
    displayName: null,
    groupName: null,
    enabled: false,
    capabilities: null,
    maxOutput: null,
    contextWindow: null,
    source: 'fetched',
    fetchedAt: null,
    ...partial
  }
}

function mount(rows: LlmProviderModel[], error: unknown = null): void {
  models.rows = rows
  models.error = error
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(ProviderModelsPanel, {
        providerId: 'default',
        protocol: 'anthropic',
        readOnly: false
      })
    )
  )
}

afterEach(() => {
  cleanup()
  upsert.mockClear()
})

describe('ProviderModelsPanel × 模型元数据目录', () => {
  test('DB 行元数据全 NULL 时，能力 chip 与上下文来自目录', () => {
    mount([row({ id: 'claude-sonnet-4-6' })])
    // caps: tools / reasoning / vision（目录 anthropic/claude-sonnet-4-6）
    expect(screen.getByText('settings.providers.models.cap.tools')).toBeTruthy()
    expect(screen.getByText('settings.providers.models.cap.vision')).toBeTruthy()
    expect(screen.getByText('settings.providers.models.cap.reasoning')).toBeTruthy()

    const ctx = screen.getByLabelText('settings.providers.models.contextWindowAria')
    const out = screen.getByLabelText('settings.providers.models.maxOutputAria')
    // 🔴 目录值走 placeholder，value 保持空 —— blur 才不会把它写进 DB
    expect((ctx as HTMLInputElement).value).toBe('')
    expect((ctx as HTMLInputElement).placeholder).toBe('1M')
    expect((out as HTMLInputElement).value).toBe('')
    expect((out as HTMLInputElement).placeholder).toBe('128K')
  })

  test('模型搜索框有读屏名称，不只靠 placeholder', () => {
    mount([row({ id: 'claude-sonnet-4-6' }), row({ id: 'claude-opus-4-1' })])
    expect(screen.getByLabelText('settings.providers.models.searchAria')).toBeTruthy()
  })

  test('DB 行有值时行赢：value 是手填值，placeholder 不改写它', () => {
    mount([row({ id: 'claude-sonnet-4-6', maxOutput: 8192, contextWindow: 131072 })])
    const ctx = screen.getByLabelText('settings.providers.models.contextWindowAria')
    const out = screen.getByLabelText('settings.providers.models.maxOutputAria')
    expect((ctx as HTMLInputElement).value).toBe('131072')
    expect((out as HTMLInputElement).value).toBe('8192')
  })

  test('目录未命中 → 与接目录之前逐字一样（无 chip，placeholder 是字面提示）', () => {
    mount([row({ id: 'my-relay-private-model-x' })])
    expect(screen.queryByText('settings.providers.models.cap.tools')).toBeNull()
    const ctx = screen.getByLabelText('settings.providers.models.contextWindowAria')
    expect((ctx as HTMLInputElement).placeholder).toBe(
      'settings.providers.models.contextWindowPlaceholder'
    )
  })
})

describe('ProviderModelsPanel × 读取失败与非法输入', () => {
  test('读取失败时显示失败态和重新加载，不说「还没有模型」', () => {
    const refetch = vi.fn()
    models.refetch = refetch
    mount([], new Error('ECONNREFUSED'))
    expect(screen.getByText('settings.providers.models.loadError')).toBeTruthy()
    expect(screen.queryByText('settings.providers.models.empty')).toBeNull()
    fireEvent.click(screen.getByText('common.reload'))
    expect(refetch).toHaveBeenCalled()
  })

  test.each(['0', '-5', '1.5', '1e5'])('最大输出填 %s：保留输入、标红、说明原因，不保存', (raw) => {
    mount([row({ id: 'm1', maxOutput: 8192 })])
    const out = screen.getByLabelText('settings.providers.models.maxOutputAria') as HTMLInputElement
    fireEvent.change(out, { target: { value: raw } })
    fireEvent.blur(out)
    expect(out.value).toBe(raw)
    expect(out.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('settings.providers.models.invalidNumber')).toBeTruthy()
    expect(upsert).not.toHaveBeenCalled()
  })

  test('非法值按 Esc 恢复原值并收起说明', () => {
    mount([row({ id: 'm1', contextWindow: 131072 })])
    const ctx = screen.getByLabelText(
      'settings.providers.models.contextWindowAria'
    ) as HTMLInputElement
    fireEvent.change(ctx, { target: { value: '0' } })
    fireEvent.blur(ctx)
    expect(screen.getByText('settings.providers.models.invalidNumber')).toBeTruthy()
    fireEvent.keyDown(ctx, { key: 'Escape' })
    expect(ctx.value).toBe('131072')
    expect(screen.queryByText('settings.providers.models.invalidNumber')).toBeNull()
  })

  test('输入法组词时的回车不添加模型，Esc 不还原数字', async () => {
    mount([row({ id: 'm1', contextWindow: 131072 })])
    const manual = screen.getByLabelText('settings.providers.models.manualAria')
    fireEvent.change(manual, { target: { value: 'my-model' } })
    fireEvent.keyDown(manual, { key: 'Enter', isComposing: true, keyCode: 229 })
    // 添加要先等未提交的删除，不是同步发出的。
    await act(async () => {})
    expect(upsert).not.toHaveBeenCalled()

    const ctx = screen.getByLabelText(
      'settings.providers.models.contextWindowAria'
    ) as HTMLInputElement
    fireEvent.change(ctx, { target: { value: '4096' } })
    fireEvent.keyDown(ctx, { key: 'Escape', isComposing: true, keyCode: 229 })
    expect(ctx.value).toBe('4096')

    fireEvent.keyDown(manual, { key: 'Enter' })
    await waitFor(() => expect(upsert).toHaveBeenCalledTimes(1))
  })

  test('合法整数照常保存', () => {
    mount([row({ id: 'm1', maxOutput: 8192 })])
    const out = screen.getByLabelText('settings.providers.models.maxOutputAria') as HTMLInputElement
    fireEvent.change(out, { target: { value: '4096' } })
    fireEvent.blur(out)
    expect(upsert).toHaveBeenCalledWith('default', { id: 'm1', maxOutput: 4096 })
  })

  test('数字框里打了「-」这类认不出的内容：不当成清空去覆盖已存的值', () => {
    // type="number" 遇到认不出的输入时 value 是空串，只有 validity.badInput 能看出来。
    mount([row({ id: 'm1', maxOutput: 8192 })])
    const out = screen.getByLabelText('settings.providers.models.maxOutputAria') as HTMLInputElement
    fireEvent.change(out, { target: { value: '' } })
    Object.defineProperty(out, 'validity', { value: { badInput: true }, configurable: true })
    fireEvent.blur(out)
    expect(upsert).not.toHaveBeenCalled()
    expect(out.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('settings.providers.models.invalidNumber')).toBeTruthy()
  })
})
