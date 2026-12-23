// 模型列表的造数：几家厂商挂在几个服务商下面。模型编号用目录里真有的（厂商归属从目录查），
// 服务商名称都是编的。
import type { Page } from '@playwright/test'

import { APP_URL, NOW_MS } from './constants'
import { patch } from './patch'

type Protocol = 'anthropic' | 'openai' | 'openai-compatible' | 'google'

interface Provider {
  id: string
  name: string
  protocol: Protocol
  models: { id: string; name?: string; reasoning?: boolean }[]
}

const RELAY: Provider = {
  id: 'default',
  name: '示例中转',
  protocol: 'anthropic',
  models: [
    { id: 'claude-sonnet-5-6' },
    { id: 'claude-opus-5-6' },
    { id: 'claude-haiku-5-5' },
    { id: 'claude-opus-4-8' },
    { id: 'gpt-5.4' }
  ]
}
const SECOND: Provider = {
  id: 'office',
  name: '示例办公网关',
  protocol: 'openai-compatible',
  models: [
    { id: 'gpt-5.4' },
    { id: 'gpt-5.4-mini' },
    { id: 'gpt-4o', reasoning: false },
    { id: 'claude-sonnet-5-6' },
    { id: 'in-house-draft-1' }
  ]
}
const GOOGLE: Provider = {
  id: 'gemini',
  name: '示例谷歌直连',
  protocol: 'google',
  models: [{ id: 'gemini-2.5-pro' }, { id: 'gemini-2.5-flash' }]
}

/** 四家厂商、三个服务商；最后一个模型目录里查不到，按服务商归一格。 */
export const MANY_VENDORS = [RELAY, SECOND, GOOGLE]
/** 只有一家厂商、一个服务商：没有图标栏，也没有小标题。 */
export const ONE_VENDOR = [{ ...RELAY, models: RELAY.models.slice(0, 3) }]
/** 名字最长的模型，量工具栏放不放得下。 */
export const LONG_NAME = [
  {
    ...RELAY,
    models: [{ id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6 Extended Thinking Preview' }]
  }
]

/** 换掉可选模型。默认模型是 claude-sonnet-5-6。在 open() 之前调。 */
export async function withModels(page: Page, providers: Provider[]): Promise<void> {
  const origin = new URL(APP_URL).origin
  const json = (data: unknown): object => ({
    status: 'success',
    schema_version: 1,
    data,
    error: null,
    meta: {}
  })
  await patch(page, '/api/chat/config', (config: Record<string, unknown>) => {
    // 默认服务商的模型不带前缀，和后端一样。
    config.enabledModels = providers.flatMap((p) =>
      p.models.map((m) => (p.id === 'default' ? m.id : `${p.id}:${m.id}`))
    )
    config.providerRegistryEnabled = true
  })
  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith('/api/llm/providers'),
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const id = new URL(route.request().url()).pathname.split('/')[4]
      if (id === undefined) {
        return route.fulfill({
          json: json({
            providers: providers.map((p, i) => ({
              id: p.id,
              protocol: p.protocol,
              displayName: p.name,
              baseUrl: 'https://models.example.com',
              headerNames: [],
              enabled: true,
              sortOrder: i,
              hasKey: true,
              keyLast4: '0000',
              isDefault: p.id === 'default',
              createdAt: NOW_MS,
              updatedAt: NOW_MS
            }))
          })
        })
      }
      const provider = providers.find((p) => p.id === decodeURIComponent(id))
      return route.fulfill({
        json: json({
          provider: id,
          models: (provider?.models ?? []).map((m) => ({
            id: m.id,
            displayName: m.name ?? null,
            groupName: null,
            enabled: true,
            capabilities: m.reasoning === undefined ? null : { reasoning: m.reasoning },
            maxOutput: null,
            contextWindow: null,
            source: 'manual',
            fetchedAt: null
          })),
          fetchedNew: 0,
          error: null
        })
      })
    }
  )
}
