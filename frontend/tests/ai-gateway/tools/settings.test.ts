// settings_search：查得到、位置写得对、不带出当前值和环境变量名、只在主对话里有。

import { afterEach, describe, expect, test, vi } from 'vitest'

import { SETTINGS_SEARCH_ITEMS } from '@shared/components/settings/settingsSearchIndex'
import { ALL_SETTINGS_PAGES } from '@shared/lib/settingsPages'

import { buildGatewayTools } from '../../../src/ai-gateway/tools'
import { createSettingsTools } from '../../../src/ai-gateway/tools/settings'
import type { GatewayToolAuditEntry } from '../../../src/ai-gateway/tools/types'
import { mockDomain, okEnvelope, runTool } from './_helpers'

interface Location {
  path: string
  path_en: string
  shown_when?: string
}
interface Output {
  total: number
  results: (Location & {
    about: string
    matched_settings?: { name: string; name_en: string; shown_when?: string }[]
  })[]
  pages?: Location[]
}

const search = (input: { query?: string; limit?: number }): Promise<Output> =>
  runTool(createSettingsTools().settings_search, input) as Promise<Output>

const ENV_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/
const KEYWORDS = [...new Set(SETTINGS_SEARCH_ITEMS.flatMap((entry) => entry.keywords))]

afterEach(() => vi.unstubAllEnvs())

describe('查得到', () => {
  test.each([
    ['同步间隔', '设置 → 账户与同步 → 同步', 'Settings → Accounts & Sync → Sync'],
    ['别老问我', '设置 → 模型与 AI → 审批与规则', 'Settings → Models & AI → Approvals & rules'],
    ['签名', '设置 → 账户与同步 → 邮件签名', 'Settings → Accounts & Sync → Email signature'],
    ['服务商', '设置 → 模型与 AI → 模型服务商', 'Settings → Models & AI → Model providers']
  ])('「%s」的第一条就是那一页，中英两种位置都有', async (query, path, pathEn) => {
    const { results } = await search({ query })
    expect(results[0]).toMatchObject({ path, path_en: pathEn })
    expect(results[0].about).not.toBe('')
  })

  test('只有英文界面里才有的说法也能查到', async () => {
    const { results } = await search({ query: 'sign-off that' })
    expect(results.map((r) => r.path)).toEqual(['设置 → 账户与同步 → 邮件签名'])
  })

  test('命中页内的设置项时写出它们的名字；一页只出现一次', async () => {
    const { results } = await search({ query: '缓存' })
    const [models, ...others] = results.filter((r) => r.path === '设置 → 模型与 AI → 默认模型')
    expect(others).toEqual([])
    expect(models.matched_settings).toHaveLength(2)
    expect(models.matched_settings).toContainEqual({
      name: '提示词缓存、自动标题与上下文压缩',
      name_en: 'Prompt cache, auto titles, and context compaction'
    })
  })

  test('只有一页的大类，位置写到大类为止', async () => {
    const { results } = await search({ query: '实验室' })
    expect(results[0]).toMatchObject({ path: '设置 → 实验室', path_en: 'Settings → Labs' })
  })

  test('命中多时默认给 5 页，total 是命中的总页数；limit 可以改', async () => {
    const five = await search({ query: 'ai' })
    expect(five.results).toHaveLength(5)
    expect(five.total).toBeGreaterThan(5)
    expect((await search({ query: 'ai', limit: 2 })).results).toEqual(five.results.slice(0, 2))
  })
})

describe('查不到', () => {
  test.each([{ query: '紫色大象' }, { query: '  ' }, {}])(
    '%o → 结果为空，列出全部页面的位置',
    async (input) => {
      const { total, results, pages } = await search(input)
      expect({ total, results }).toEqual({ total: 0, results: [] })
      expect(pages).toHaveLength(ALL_SETTINGS_PAGES.length)
      expect(new Set(pages!.map((p) => p.path)).size).toBe(ALL_SETTINGS_PAGES.length)
      for (const { path, path_en: pathEn } of pages!) {
        expect(path).toMatch(/^设置( → [^→{}]+){1,2}$/)
        expect(pathEn).toMatch(/^Settings( → [^→{}]+){1,2}$/)
      }
    }
  )

  test('命中时不附全部页面', async () => {
    expect(await search({ query: '签名' })).not.toHaveProperty('pages')
  })
})

describe('不带出内部信息', () => {
  test('环境变量名能用来查，但任何查询的结果里都没有环境变量名', async () => {
    const envNames = KEYWORDS.filter((keyword) => ENV_NAME.test(keyword))
    expect(envNames).toContain('RADAR_POLL_INTERVAL')
    expect((await search({ query: 'RADAR_POLL_INTERVAL' })).results[0].path).toBe(
      '设置 → 账户与同步 → 同步'
    )
    for (const query of ['', ...KEYWORDS]) {
      expect(JSON.stringify(await search({ query, limit: ALL_SETTINGS_PAGES.length })), query).not.toMatch(ENV_NAME)
    }
  })

  test('配置里有值也不带出来，也不向后端要', async () => {
    const before = await search({ query: '同步' })
    for (const keyword of KEYWORDS) {
      if (ENV_NAME.test(keyword)) vi.stubEnv(keyword, 'current-value-sentinel')
    }
    const fetched = vi.fn(() => okEnvelope({}))
    const tools = buildGatewayTools({ domain: mockDomain(fetched), contextMode: 'manual_chat' })
    expect(await runTool(tools.settings_search, { query: '同步' })).toEqual(before)
    expect(fetched).not.toHaveBeenCalled()
  })

  test('描述里写明不知道当前值、也不能改', () => {
    expect(createSettingsTools().settings_search.description).toMatch(
      /does not know the current value of any setting and cannot change one/
    )
  })
})

describe('注册', () => {
  const names = (opts: Partial<Parameters<typeof buildGatewayTools>[0]>): string[] =>
    Object.keys(buildGatewayTools({ domain: mockDomain(() => okEnvelope([])), ...opts }))

  test('主对话里有，关掉所有技能也还在', () => {
    expect(names({ contextMode: 'manual_chat' })).toContain('settings_search')
    expect(names({ contextMode: 'manual_chat', advertisedSkills: [] })).toContain('settings_search')
  })

  test.each([
    'untrusted_trigger',
    'cron_headless',
    'im_chat',
    'matter_followup',
    'contact_governance',
    undefined
  ] as const)('%s → 不注册', (contextMode) => {
    expect(names({ contextMode })).not.toContain('settings_search')
  })

  test('团队成员的单独对话 → 不注册', () => {
    expect(names({ contextMode: 'manual_chat', sessionAgentId: 'agent-1' })).not.toContain(
      'settings_search'
    )
  })

  test('调用记进审计', async () => {
    const collector: GatewayToolAuditEntry[] = []
    await runTool(createSettingsTools(collector).settings_search, { query: '签名' })
    expect(collector).toMatchObject([{ toolName: 'settings_search', status: 'ok' }])
  })
})
