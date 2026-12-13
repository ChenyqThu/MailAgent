// Sprint 2 — ai_labels.ts mapping coverage. Renderer-side helper mapping
// the LLM's Chinese `action_type` enum to the English short-code chip that
// satisfies DESIGN.md §14 #2 + §16.6 (no CJK at text-micro/meta).

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, test } from 'vitest'

import {
  actionLabelChinese,
  actionTypeLabel,
  categoryLabel,
  mailActionLabel,
  mapActionLabel,
  reportBadgeLabel,
  reportPriorityLabel
} from '../../src/shared/lib/ai_labels'
import i18n from '../../src/shared/i18n'

describe('actionTypeLabel', () => {
  test('按界面语言显示，没收录的原样显示，空值不显示', () => {
    const en = i18n.getFixedT('en-US')
    expect(actionTypeLabel('需要回复', en)).not.toMatch(/[\u4e00-\u9fff]/)
    expect(actionTypeLabel('需要Review', en)).toBe(actionTypeLabel('需要 Review', en))
    expect(actionTypeLabel('需要回复', i18n.getFixedT('zh-CN'))).toBe('需要回复')
    expect(actionTypeLabel('未来的新枚举值', en)).toBe('未来的新枚举值')
    expect(actionTypeLabel('constructor', en)).toBe('constructor')
    expect(actionTypeLabel(' ', en)).toBeNull()
  })
})

describe('categoryLabel', () => {
  test('内置类别按界面语言显示，自定义类别原样显示；中文界面写「需要审阅」', () => {
    const en = i18n.getFixedT('en-US')
    const zh = i18n.getFixedT('zh-CN')
    expect(categoryLabel('🛠️ 技术讨论', en)).toBe('🛠️ Engineering')
    expect(categoryLabel('🛠️ 技术讨论', zh)).toBe('🛠️ 技术讨论')
    expect(categoryLabel('🎯 客户成功', en)).toBe('🎯 客户成功')
    expect(categoryLabel('constructor', en)).toBe('constructor')
    expect(actionTypeLabel('需要Review', zh)).toBe('需要审阅')
  })
})

describe('reportPriorityLabel', () => {
  test('报告里的优先级原值（带 emoji 的中文）按界面语言显示，不带 emoji；没收录的原样显示', () => {
    const en = i18n.getFixedT('en-US')
    const zh = i18n.getFixedT('zh-CN')
    expect(reportPriorityLabel('🔴 紧急', en)).toBe('Critical')
    expect(reportPriorityLabel('🟡 重要', en)).toBe('Important')
    expect(reportPriorityLabel('🟢 一般', en)).toBe('Normal')
    expect(reportPriorityLabel('⚪ 低', en)).toBe('Low')
    expect(reportPriorityLabel('🔴 紧急', zh)).toBe('紧急')
    expect(reportPriorityLabel('紧急', zh)).toBe('紧急')
    expect(reportPriorityLabel('🟠 紧迫', zh)).toBe('较急')
    expect(reportPriorityLabel('自定义', en)).toBe('自定义')
  })
})

describe('mapActionLabel', () => {
  test('production-observed Chinese labels map to ASCII short codes', () => {
    expect(mapActionLabel('需要回复')).toBe('REPLY')
    expect(mapActionLabel('需要决策')).toBe('DECIDE')
    expect(mapActionLabel('需要会议')).toBe('MEETING')
    expect(mapActionLabel('需要Review')).toBe('REVIEW')
    expect(mapActionLabel('仅供参考')).toBe('FYI')
  })

  test('rare-but-prompted labels (not yet observed in sample)', () => {
    expect(mapActionLabel('需要跟进')).toBe('FOLLOWUP')
    expect(mapActionLabel('等待响应')).toBe('WAITING')
    expect(mapActionLabel('已完结')).toBe('DONE')
  })

  test('whitespace around the label is tolerated', () => {
    expect(mapActionLabel('  需要回复  ')).toBe('REPLY')
    expect(mapActionLabel('\t仅供参考\n')).toBe('FYI')
  })

  test('unmapped values fall back to "?" (chip stays stable shape)', () => {
    expect(mapActionLabel('未来的新枚举值')).toBe('?')
    expect(mapActionLabel('completely unknown')).toBe('?')
  })

  test('null / empty / undefined → null (caller hides the chip)', () => {
    expect(mapActionLabel(null)).toBeNull()
    expect(mapActionLabel(undefined)).toBeNull()
    expect(mapActionLabel('')).toBeNull()
    expect(mapActionLabel('   ')).toBeNull()
  })
})

describe('actionLabelChinese', () => {
  test('round-trips the Chinese label trimmed', () => {
    expect(actionLabelChinese('需要回复')).toBe('需要回复')
    expect(actionLabelChinese('  仅供参考  ')).toBe('仅供参考')
  })

  test('null / empty → null', () => {
    expect(actionLabelChinese(null)).toBeNull()
    expect(actionLabelChinese('')).toBeNull()
    expect(actionLabelChinese('   ')).toBeNull()
  })
})

/** 后端的建议操作枚举是唯一来源：新加一个值而前端没跟，界面就会显示英文原值。 */
function backendMailActions(): string[] {
  const schema = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../src/llm_agent/schema.py'),
    'utf-8'
  )
  const block = /MAIL_ACTIONS_ENUM[^=]*=\s*\[([\s\S]*?)\]/.exec(schema)?.[1] ?? ''
  const values = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
  // canary：抽取失效时下面的断言会恒真。
  expect(values).toContain('✅ Marked as Read')
  return values
}

describe('mailActionLabel', () => {
  test('后端每个建议操作在两种语言下都有文案，不带 emoji', () => {
    const en = i18n.getFixedT('en-US')
    const zh = i18n.getFixedT('zh-CN')
    for (const value of backendMailActions()) {
      const enText = mailActionLabel(value, en)
      const zhText = mailActionLabel(value, zh)
      expect(enText, value).not.toBe(value)
      expect(enText, value).not.toMatch(/agents\.mailAction|[^\x20-\x7e]/)
      expect(zhText, value).toMatch(/[\u4e00-\u9fff]/)
      expect(zhText, value).not.toMatch(/agents\.mailAction/)
    }
    expect(mailActionLabel('✅ Marked as Read', zh)).toBe('标为已读')
    expect(mailActionLabel('↩️ Replied', en)).toBe('Reply')
  })

  test('没收录的值原样显示', () => {
    const en = i18n.getFixedT('en-US')
    expect(mailActionLabel('🚀 Launched', en)).toBe('🚀 Launched')
    expect(mailActionLabel('constructor', en)).toBe('constructor')
  })
})

describe('reportBadgeLabel', () => {
  test('新报告的键和老报告的中文原值取同一条文案', () => {
    const t = ((key: string) => `<${key}>`) as unknown as Parameters<typeof reportBadgeLabel>[1]
    expect(reportBadgeLabel('replied', t)).toBe('<agents.block.badge.replied>')
    expect(reportBadgeLabel('已回复', t)).toBe('<agents.block.badge.replied>')
    expect(reportBadgeLabel('flagged', t)).toBe('<agents.block.badge.flagged>')
    expect(reportBadgeLabel('已标旗', t)).toBe('<agents.block.badge.flagged>')
    expect(reportBadgeLabel('pinned', t)).toBe('<agents.block.badge.pinned>')
    expect(reportBadgeLabel('置顶', t)).toBe('<agents.block.badge.pinned>')
  })

  test('没收录的值原样显示', () => {
    const t = ((key: string) => `<${key}>`) as unknown as Parameters<typeof reportBadgeLabel>[1]
    expect(reportBadgeLabel('archived', t)).toBe('archived')
    expect(reportBadgeLabel('constructor', t)).toBe('constructor')
  })
})
