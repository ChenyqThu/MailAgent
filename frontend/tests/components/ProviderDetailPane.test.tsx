// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { LlmProviderSummary } from '@shared/hooks/useLlmProviders'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const { update } = vi.hoisted(() => ({ update: vi.fn(async () => ({})) }))
vi.mock('@shared/hooks/useLlmProviders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/hooks/useLlmProviders')>()),
  updateLlmProvider: update,
  useLlmProviderModels: () => ({ models: [], isLoading: false, isError: false, error: null })
}))

import { ProviderDetailPane } from '@shared/components/settings/providers/ProviderDetailPane'

const PROVIDER: LlmProviderSummary = {
  id: 'relay',
  protocol: 'anthropic',
  displayName: 'Relay',
  baseUrl: 'https://relay.example.com',
  headerNames: [],
  enabled: true,
  sortOrder: 0,
  hasKey: false,
  keyLast4: null,
  isDefault: false,
  createdAt: 0,
  updatedAt: 0
}

afterEach(() => {
  cleanup()
  update.mockClear()
})

describe('ProviderDetailPane', () => {
  test.each([
    ['settings.providers.displayName', { displayName: 'draft' }],
    ['settings.providers.baseUrl', { baseUrl: 'draft' }],
    ['settings.providers.apiKey.label', { apiKey: 'draft' }]
  ])('输入法组词时的回车不保存 %s', async (label, patch) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProviderDetailPane
          provider={PROVIDER}
          readOnly={false}
          actions={{
            toggle: vi.fn(),
            enablePrivacyMask: vi.fn(),
            remove: vi.fn(),
            clearSecret: vi.fn(),
            restoreLocalKey: vi.fn(async () => undefined)
          }}
          usedBy={null}
          created={null}
          onClose={vi.fn()}
          onOpenPrivacyRules={vi.fn()}
        />
      </QueryClientProvider>
    )
    const input = screen.getByLabelText(label)
    fireEvent.change(input, { target: { value: 'draft' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 })
    // API Key 的保存要先等未提交的清除，不是同步发出的。
    await act(async () => {})
    expect(update).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(update).toHaveBeenCalledWith('relay', patch))
  })
})
