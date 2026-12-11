// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { ImageModelSection } from '@shared/components/settings/custom-ai/ImageModelSection'
import { useEnvStore } from '@shared/state/env'

await i18n.changeLanguage('zh-CN')

const HINT = '当前选择的模型不可用，请重新选择。'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function mountWith(relayEnabled: boolean): Promise<void> {
  useEnvStore.setState({
    state: {
      status: 'ready',
      snapshot: { values: { IMAGE_GEN_MODEL: 'relay:img-1' }, secretKeys: [], path: '/tmp/fake.env' }
    }
  } as never)
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const data = String(input).endsWith('/llm/providers')
      ? {
          providers: [
            {
              id: 'relay',
              protocol: 'openai',
              displayName: '中转',
              headerNames: [],
              enabled: relayEnabled,
              hasKey: true
            }
          ],
          version: 1
        }
      : { providerRegistryEnabled: true, enabledModels: relayEnabled ? ['relay:img-1'] : [] }
    return new Response(JSON.stringify({ status: 'success', data }), { status: 200 })
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ImageModelSection />
    </QueryClientProvider>
  )
  await screen.findByText(/img-1/)
}

test('选中的模型所属服务商已停用：标出原因并提示重新选择', async () => {
  await mountWith(false)
  expect(await screen.findByText(HINT)).toBeTruthy()
  expect(screen.getByText('img-1 （服务商已停用或已删除）')).toBeTruthy()
})

test('服务商可用时没有提示', async () => {
  await mountWith(true)
  expect(screen.queryByText(HINT)).toBeNull()
})
