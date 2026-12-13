import { describe, expect, test } from 'vitest'

import { enumLabel } from '@shared/lib/enumLabel'
import i18n from '../../../src/shared/i18n'

const zh = i18n.getFixedT('zh-CN')
const en = i18n.getFixedT('en-US')

describe('enumLabel', () => {
  test('认得的值按界面语言显示，不带 title', () => {
    expect(enumLabel(en, 'common', 'reload', { onUnknown: 'generic' })).toEqual({
      text: 'Reload',
      known: true
    })
    expect(enumLabel(zh, 'common', 'reload', { onUnknown: 'raw' })).toEqual({
      text: '重新加载',
      known: true
    })
  })

  test('系统词表认不出时显示通用说法，原值放进 title', () => {
    expect(enumLabel(zh, 'common', 'futureState', { onUnknown: 'generic' })).toEqual({
      text: '未识别的值',
      title: 'futureState',
      known: false
    })
    expect(enumLabel(en, 'common', 'futureState', { onUnknown: 'generic' }).text).toBe(
      'Unrecognized'
    )
  })

  test('可以换一个通用说法', () => {
    expect(
      enumLabel(zh, 'common', 'futureState', {
        onUnknown: 'generic',
        genericKey: 'common.unknownAgent'
      })
    ).toEqual({ text: '未知 Agent', title: 'futureState', known: false })
  })

  test('开放词表认不出时原样显示', () => {
    expect(enumLabel(en, 'common', '🎯 客户成功', { onUnknown: 'raw' })).toEqual({
      text: '🎯 客户成功',
      known: false
    })
  })

  test('命中的是嵌套对象、原型属性或带点的值时都算认不出', () => {
    // today.why 是一组文案，不是一条
    expect(enumLabel(en, 'today', 'why', { onUnknown: 'generic' })).toMatchObject({ known: false })
    expect(enumLabel(en, 'common', 'constructor', { onUnknown: 'generic' })).toMatchObject({
      known: false
    })
    expect(enumLabel(en, 'today', 'why.reply', { onUnknown: 'raw' })).toEqual({
      text: 'why.reply',
      known: false
    })
  })

  test('空值返回空串，不显示通用说法', () => {
    expect(enumLabel(en, 'common', null, { onUnknown: 'generic' })).toEqual({
      text: '',
      known: false
    })
    expect(enumLabel(en, 'common', '  ', { onUnknown: 'raw' })).toEqual({ text: '', known: false })
  })
})

describe('common 文案原语', () => {
  test('labelValue 跟随界面语言使用全角或半角冒号', () => {
    expect(zh('common.labelValue', { label: '收件人', value: 'Alice' })).toBe('收件人：Alice')
    expect(en('common.labelValue', { label: 'To', value: 'Alice' })).toBe('To: Alice')
  })
})
