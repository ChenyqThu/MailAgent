// useLlmProviders — providerRef 分组纯函数（task 07-12 P3）。
//
// 分组规则 = prd §4.3b providerRef 解析的显示面镜像：按**第一个** ':' 切分，无 ':' →
// default 组；default 恒排最前，其余按首现顺序；model id 内含 ':' 合法（只认第一个）。

import { describe, expect, test } from 'vitest'

import {
  DEFAULT_PROVIDER_ID,
  groupModelRefs,
  isProviderUnavailable,
  llmSecretClearId,
  providerUsage,
  stripProviderPrefix,
  withPendingClears,
  type LlmProviderSummary
} from '../../src/shared/hooks/useLlmProviders'

describe('groupModelRefs', () => {
  test('裸 id 全落 default 组（legacy 兼容）', () => {
    expect(groupModelRefs(['claude-sonnet-4-6', 'gpt-5.5'])).toEqual([
      { providerId: DEFAULT_PROVIDER_ID, refs: ['claude-sonnet-4-6', 'gpt-5.5'] }
    ])
  })

  test('providerRef 按第一个冒号切分；default 恒最前，其余按首现顺序', () => {
    const groups = groupModelRefs([
      'kimi:kimi-k2',
      'claude-sonnet-4-6',
      'dash:qwen-max',
      'kimi:kimi-k2-thinking'
    ])
    expect(groups).toEqual([
      { providerId: DEFAULT_PROVIDER_ID, refs: ['claude-sonnet-4-6'] },
      { providerId: 'kimi', refs: ['kimi-k2', 'kimi-k2-thinking'].map((m) => `kimi:${m}`) },
      { providerId: 'dash', refs: ['dash:qwen-max'] }
    ])
  })

  test('model id 内含冒号只认第一个（OpenRouter 式 id 不被二次切）', () => {
    expect(groupModelRefs(['or:openai/gpt-4o:free'])).toEqual([
      { providerId: 'or', refs: ['or:openai/gpt-4o:free'] }
    ])
    expect(stripProviderPrefix('or:openai/gpt-4o:free')).toBe('openai/gpt-4o:free')
  })

  test('stripProviderPrefix 对裸 id 恒等', () => {
    expect(stripProviderPrefix('claude-sonnet-4-6')).toBe('claude-sonnet-4-6')
  })

  test('空列表 → 空组', () => {
    expect(groupModelRefs([])).toEqual([])
  })
})

describe('providerUsage', () => {
  test('按服务商归类；裸 id 归 default，备用模型按逗号拆开', () => {
    const usage = providerUsage({
      LLM_MODEL: 'claude-sonnet-4-6',
      LLM_FALLBACK_MODELS: 'kimi:k2, kimi:k1 ,dash:qwen-max,',
      IMAGE_GEN_MODEL: 'dash:image',
      MEMORY_CAPTURE_MODEL: ''
    })
    expect(Object.fromEntries(usage)).toEqual({
      default: [
        'settings.ai.model.label',
        'settings.ai.translateModel.label',
        'settings.memoryCaptureModel.title'
      ],
      kimi: ['settings.providers.usage.fallback'],
      dash: ['settings.providers.usage.fallback', 'settings.imageGenModel.title']
    })
  })

  test('没设过模型时用的是内置默认模型，算在 default 头上；没设过的图像模型不算', () => {
    expect(Object.fromEntries(providerUsage({}))).toEqual({
      default: [
        'settings.ai.model.label',
        'settings.ai.translateModel.label',
        'settings.memoryCaptureModel.title'
      ]
    })
  })

  test('翻译单独配了网关或 Key 时不算在服务商头上', () => {
    const env = { LLM_TRANSLATE_MODEL: 'kimi:k2' }
    expect(providerUsage(env).has('kimi')).toBe(true)
    expect(providerUsage({ ...env, LLM_TRANSLATE_API_KEY: '***' }).has('kimi')).toBe(false)
    expect(providerUsage({ ...env, LLM_TRANSLATE_BASE_URL: 'https://t' }).has('kimi')).toBe(false)
    expect(providerUsage({ LLM_TRANSLATE_API_KEY: '***' }).get('default')).not.toContain(
      'settings.ai.translateModel.label'
    )
  })
})

const provider = (over: Partial<LlmProviderSummary>): LlmProviderSummary =>
  ({
    id: 'kimi',
    enabled: true,
    hasKey: true,
    keyLast4: '1234',
    keyCount: 3,
    extraKeyLast4s: ['aaaa', 'bbbb'],
    headerNames: ['X-A', 'X-B'],
    ...over
  }) as LlmProviderSummary

test('withPendingClears 只把正在清除的那几项显示为已清除', () => {
  const clearing = new Set([
    llmSecretClearId('kimi', 'apiKey'),
    llmSecretClearId('kimi', 'header:X-A'),
    llmSecretClearId('other', 'extraApiKeys')
  ])
  expect(withPendingClears(provider({}), clearing)).toMatchObject({
    hasKey: false,
    keyLast4: null,
    keyCount: 2,
    extraKeyLast4s: ['aaaa', 'bbbb'],
    headerNames: ['X-B']
  })
})

test('isProviderUnavailable：停用或删除才算，列表没读到时不下结论', () => {
  const providers = [provider({}), provider({ id: 'off', enabled: false })]
  expect(isProviderUnavailable('kimi:k2', providers)).toBe(false)
  expect(isProviderUnavailable('off:m', providers)).toBe(true)
  expect(isProviderUnavailable('gone:m', providers)).toBe(true)
  expect(isProviderUnavailable('kimi:k2,gone:m', providers)).toBe(true)
  expect(isProviderUnavailable('', providers)).toBe(false)
  expect(isProviderUnavailable('gone:m', [])).toBe(false)
})
