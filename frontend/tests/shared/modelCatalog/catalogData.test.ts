// 模型目录数据本身的合格检查。每日发布任务对刚拉到的新数据跑本文件，通过才发布。
//
// 🔴 不要在这里断言某个具体型号存在：上游会下架旧型号，那会让每日发布一直失败。

import { describe, expect, test } from 'vitest'

import { PROVIDER_ICONS } from '@shared/components/icons/providers/providerIconMap'
import catalogJson from '@shared/modelCatalog/catalog.json'
import {
  LOCAL_CATALOG_OVERRIDES,
  MODEL_CATALOG_GENERATED_AT,
  PREFERRED_CATALOG_PROVIDERS
} from '@shared/modelCatalog/lookup'

const catalog = catalogJson as unknown as {
  providers: Record<string, { name: string; models: Record<string, unknown> }>
}

describe('catalog.json 快照本身', () => {
  test('🔴 一家中转/聚合器都不收（收了就会出现「同 id 不同值」的随机命中）', () => {
    for (const aggregator of ['openrouter', 'nano-gpt', 'aihubmix', 'vercel', 'opencode']) {
      expect(catalog.providers[aggregator], `快照收了聚合器 ${aggregator}`).toBeUndefined()
    }
  })

  test('规模在预期量级（异常缩水 = sync 脚本挂了但产物还在，静默丢元数据）', () => {
    const rows = Object.values(catalog.providers).reduce(
      (n, p) => n + Object.keys(p.models).length,
      0
    )
    expect(Object.keys(catalog.providers).length).toBeGreaterThanOrEqual(15)
    expect(rows).toBeGreaterThan(300)
  })

  test('带生成日期（NOTICE 要求：快照必须能说清自己是哪天的）', () => {
    expect(MODEL_CATALOG_GENERATED_AT).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  test('链里列到的 provider 必须真的在快照里（漏收一家 = 整条链静默失效）', () => {
    const referenced = new Set(Object.values(PREFERRED_CATALOG_PROVIDERS).flat())
    // openrouter 是有意不收的聚合器，它的链里也就没有它自己。
    expect(referenced.has('openrouter')).toBe(false)
    for (const pid of referenced) {
      expect(
        catalog.providers[pid] ?? LOCAL_CATALOG_OVERRIDES[pid],
        `链里引用了快照或本地覆盖里没有的 provider: ${pid}`
      ).toBeTruthy()
    }
  })
})

/** 目录里有条目、但本仓**有意**没有 logo 资产的家。解析对它们会降级到 providerId/protocol
 *  （= 与引入目录之前逐字一样），不是 bug。要加资产就从这里删一行。
 *
 *  09-02 清空：原先登记的七家（cohere / fireworks-ai / groq / mistral / perplexity /
 *  togetherai / xai）已从 lobe-icons 补齐 mono 资产。 */
const CATALOG_PROVIDERS_WITHOUT_ICON = new Set<string>([])

describe('目录厂商 × 图标表的覆盖闸', () => {
  test('🔴 catalog.json 的每个 provider 要么有 logo，要么显式登记在「无资产」名单里', () => {
    const missing = Object.keys(catalog.providers).filter(
      (pid) => !PROVIDER_ICONS[pid] && !CATALOG_PROVIDERS_WITHOUT_ICON.has(pid)
    )
    // 快照是 `pnpm catalog:models` 的生成物 —— 新厂商进来时这道闸红，逼一次「补别名还是
    // 登记无资产」的决定，而不是静默降级成上游 provider 的 logo（那正是本次修的 bug）。
    expect(missing, `目录厂商没有 logo 也没登记: ${missing.join(', ')}`).toEqual([])
  })

  test('「无资产」名单不许留过期项（真加了资产要同步删）', () => {
    for (const pid of CATALOG_PROVIDERS_WITHOUT_ICON) {
      expect(PROVIDER_ICONS[pid], `${pid} 已有 logo，应从无资产名单里删掉`).toBeUndefined()
    }
  })
})
