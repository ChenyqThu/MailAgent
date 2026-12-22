// 默认外观的稳定性：agent_id 和 legacy oreo 配置到外观的对应关系逐条钉死，防止重构时静默换脸。

import { describe, expect, test } from 'vitest'

import { deriveBotAvatar, mapLegacyGeneratedToBot } from '../../../src/shared/bot-avatar/random'

describe('deriveBotAvatar：agent_id 确定性派生（golden 钉死）', () => {
  // 任何一条翻红都意味着所有没选过头像的 agent 会换脸，不能只改断言了事
  const GOLDENS: ReadonlyArray<[string, string, string]> = [
    ['daily_report', 'circle', 'blue'],
    ['search', 'ghost', 'brown'],
    ['preprocess', 'hexagon', 'yellow'],
    ['custom_ai', 'circle', 'blue'],
    ['project_progress', 'cloud', 'red'],
    // 空 id 兜底种子 'mailagent'（对齐 resolveAgentAvatar 的 || 兜底）
    ['', 'triangle', 'brown']
  ]

  test.each(GOLDENS)('%j -> %s/%s', (agentId, shape, color) => {
    expect(deriveBotAvatar(agentId)).toEqual({ type: 'bot', shape, color })
  })

  test('同 id 恒同结果', () => {
    expect(deriveBotAvatar('daily_report')).toEqual(deriveBotAvatar('daily_report'))
  })
})

describe('mapLegacyGeneratedToBot：oreo → bot 确定性映射（golden 钉死）', () => {
  const GOLDENS: ReadonlyArray<[string, string, string, string]> = [
    ['bloom', 'rose', 'pebble', 'teal'],
    ['silk', 'ocean', 'squircle', 'orange'],
    ['flare', 'ember', 'triangle', 'orange'],
    ['nova', 'meadow', 'cloud', 'brown'],
    ['jade', 'dusk', 'ghost', 'blue']
  ]

  test.each(GOLDENS)('%s/%s -> %s/%s', (shape, palette, botShape, botColor) => {
    expect(mapLegacyGeneratedToBot({ shape, palette })).toEqual({
      type: 'bot',
      shape: botShape,
      color: botColor
    })
  })

  test('variant_id 有意不进 hash（同 shape+palette 恒同脸）', () => {
    expect(mapLegacyGeneratedToBot({ shape: 'nova', palette: 'meadow', variant_id: 'v1' })).toEqual(
      mapLegacyGeneratedToBot({ shape: 'nova', palette: 'meadow' })
    )
  })
})
