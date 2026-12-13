// 重复规则「编辑器状态 ↔ RRULE 串 ↔ 自然语言回显」一致性闸（08-27 P4d）。
//
// 回显是这一批唯一新增的语义面：控件排成一句话之后，用户判断自己设对没有靠的就是
// 下面那行字。它错了不会有任何报错，所以两条方向都钉住：
//   ① 编辑器状态 → buildRRule 出的 RRULE 串
//   ② parse 原串 → 回显那句话（即「别人写的 RRULE 我也能念对」）
//
// 🔴 词条从 **真实 locale JSON** 取（不是测试里另写一份 labels）—— 组件里的默认值与
// JSON 漂了、或者哪个 key 被删了，这里当场红。

import { describe, expect, test } from 'vitest'

import {
  buildRRule,
  parseRRule,
  type RRuleState
} from '../../src/shared/components/calendar/lib/rrule'
import {
  describeRRule,
  isRRuleEditable,
  rruleSummaryLabels,
  summarizeRRule
} from '../../src/shared/components/calendar/lib/rruleSummary'
import { loadLocaleDict, type SupportedLocale } from '../helpers/loadLocale'

function labelsOf(locale: SupportedLocale): ReturnType<typeof rruleSummaryLabels> {
  const json: unknown = loadLocaleDict(locale)
  return rruleSummaryLabels((key) => {
    let node: unknown = json
    for (const seg of key.split('.')) {
      node =
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[seg]
          : undefined
    }
    // 缺 key 就还一个显眼的哨兵，而不是悄悄回落默认值 —— 回落会让「词条被删」全绿。
    return typeof node === 'string' ? node : `<MISSING ${key}>`
  })
}

const ZH = labelsOf('zh-CN')
const EN = labelsOf('en-US')

function state(over: Partial<RRuleState>): RRuleState {
  return { freq: 'NONE', interval: 1, byday: [], end: 'never', count: 10, until: '', ...over }
}

/** 四条代表性规则：周多日 / COUNT 结束 / UNTIL 结束 / 无结束（+ interval>1 的两条）。 */
const CASES: Array<{ name: string; state: RRuleState; rrule: string; zh: string; en: string }> = [
  {
    name: '周多日 · 无结束',
    state: state({ freq: 'WEEKLY', byday: ['MO', 'WE'] }),
    rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
    zh: '每周一、三',
    en: 'Every week on Mon, Wed'
  },
  {
    name: '周多日 · COUNT 结束',
    state: state({ freq: 'WEEKLY', byday: ['MO', 'WE'], end: 'count', count: 10 }),
    rrule: 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10',
    zh: '每周一、三，共 10 次',
    en: 'Every week on Mon, Wed, 10 times'
  },
  {
    name: '每天 · UNTIL 结束',
    state: state({ freq: 'DAILY', end: 'until', until: '2026-12-31' }),
    rrule: 'FREQ=DAILY;UNTIL=20261231T235959Z',
    zh: '每天，到 2026-12-31 止',
    en: 'Every day, until 2026-12-31'
  },
  {
    name: '每 3 月 · 无结束',
    state: state({ freq: 'MONTHLY', interval: 3 }),
    rrule: 'FREQ=MONTHLY;INTERVAL=3',
    zh: '每 3 个月',
    en: 'Every 3 months'
  },
  {
    name: '每 2 周多日（interval>1 换一句，免得读成「每两个周二」）',
    state: state({ freq: 'WEEKLY', interval: 2, byday: ['TU', 'TH'] }),
    rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH',
    zh: '每 2 周的二、四',
    en: 'Every 2 weeks on Tue, Thu'
  }
]

describe('① 编辑器状态 → RRULE 串', () => {
  test.each(CASES)('$name', ({ state: s, rrule }) => {
    expect(buildRRule(s)).toBe(rrule)
  })
})

describe('② parse 原串 → 自然语言回显', () => {
  test.each(CASES)('$name（zh）', ({ rrule, zh }) => {
    expect(summarizeRRule(parseRRule(rrule), ZH)).toBe(zh)
  })
  test.each(CASES)('$name（en）', ({ rrule, en }) => {
    expect(summarizeRRule(parseRRule(rrule), EN)).toBe(en)
  })
})

describe('回显的边角', () => {
  test('不重复时说「不重复」，不说「每 undefined」', () => {
    expect(summarizeRRule(state({}), ZH)).toBe('不重复')
    expect(summarizeRRule(state({}), EN)).toBe('Does not repeat')
  })

  test('星期按周一首序念，与 BYDAY 输出序一致（点选先后不改句子）', () => {
    const clicked = state({ freq: 'WEEKLY', byday: ['FR', 'MO', 'WE'] })
    expect(summarizeRRule(clicked, ZH)).toBe('每周一、三、五')
    expect(buildRRule(clicked)).toBe('FREQ=WEEKLY;BYDAY=MO,WE,FR')
  })

  test('选了「按星期」但一个都没勾 → 退回不带星期的句子（不留空挂着的「的」）', () => {
    expect(summarizeRRule(state({ freq: 'WEEKLY' }), ZH)).toBe('每周')
  })

  test('UNTIL 没填日期时不说半句', () => {
    expect(summarizeRRule(state({ freq: 'DAILY', end: 'until', until: '' }), ZH)).toBe('每天')
  })
})

describe('只读展示：编辑器表达不了的规则不硬翻', () => {
  const zh = (rrule: string): string => describeRRule(rrule, (_key, dflt) => dflt)
  test.each([
    ['FREQ=WEEKLY;BYDAY=MO,WE', '每周一、三'],
    ['FREQ=MONTHLY;BYDAY=2TU', '每月'],
    ['FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2', '每月'],
    ['FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1', '每年'],
    // 说成「每天」「每月」就错了的
    ['FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', '自定义重复'],
    ['FREQ=MONTHLY;BYDAY=1TU,3TU', '自定义重复'],
    ['FREQ=MONTHLY;BYDAY=TU', '自定义重复'],
    ['FREQ=WEEKLY;BYDAY=MO;BYMONTH=9', '自定义重复'],
    ['FREQ=HOURLY;INTERVAL=6', '自定义重复']
  ])('%s → %s', (rrule, text) => {
    expect(zh(rrule)).toBe(text)
  })
})

describe('isRRuleEditable：编辑器能原样表达的规则才可编辑', () => {
  test.each([
    ['', true],
    ['FREQ=DAILY', true],
    ['FREQ=WEEKLY;BYDAY=MO,WE', true],
    ['RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO;WKST=SU', true],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;COUNT=10', true],
    ['FREQ=MONTHLY;INTERVAL=3', true],
    ['FREQ=YEARLY', true],
    ['FREQ=WEEKLY;BYDAY=FR;UNTIL=20270101T075959Z', true],
    ['freq=weekly;byday=mo', true],
    ['FREQ=MONTHLY;BYMONTHDAY=15', false],
    ['FREQ=MONTHLY;BYDAY=2TU', false],
    ['FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2', false],
    ['FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1', false],
    ['FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', false],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=SU', true],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=MO', true],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU', false],
    ['FREQ=HOURLY;INTERVAL=6', false],
    ['FREQ=WEEKLY;COUNT=0', false]
  ])('%s → %s', (rrule, editable) => {
    expect(isRRuleEditable(rrule)).toBe(editable)
  })
})
