import { describe, expect, test } from 'vitest'

import { loadLocaleDict } from '../helpers/loadLocale'
import baseline from './settingsCopy.baseline.json'

/**
 * 设置文案闸：frontend/DESIGN.md 第 10 节里能机械判断的写法，只查 zh-CN 的 settings.*。
 *
 * settingsCopy.baseline.json 是还没改的旧文案，只许删不许加：改好一条就从里面删掉，
 * 表里有、实际已经没有的条目也会报错。新文案碰到检查，直接按提示改。
 */
interface CopyRule {
  id: string
  leaf: RegExp
  /** 不检查的键，写明理由。 */
  skip?: RegExp
  bad: (text: string) => boolean
  use: string
}

const TITLE = /^(label|title)$/
const HELP = /^(helper|desc|intro)$/

const RULES: readonly CopyRule[] = [
  {
    id: 'helpNeedsPeriod',
    leaf: HELP,
    bad: (s) => !/[。？！）]$/.test(s),
    use: '说明是句子，以句号结尾'
  },
  {
    id: 'helpTooLong',
    leaf: HELP,
    // 确认弹窗要把后果写全，不限长度。
    skip: /Dialog\.desc$/,
    bad: (s) => s.length > 60,
    use: '说明最多两句、60 字以内，其余放进「高级」或悬停提示'
  },
  {
    id: 'helpSaysDefault',
    leaf: HELP,
    bad: (s) => /默认(开启|关闭|关[：:，。；])/.test(s),
    use: '开关不写默认值'
  },
  {
    id: 'helpSaysRestart',
    leaf: HELP,
    bad: (s) => /重启后台服务|立即生效|保存即生效|(不需要?|不用|需)重启/.test(s),
    use: '立即生效的不写；需重启后台服务的由顶部横幅提示'
  },
  {
    id: 'titleHasPeriod',
    leaf: TITLE,
    bad: (s) => /。$/.test(s),
    use: '标题不加句号'
  },
  {
    id: 'titleHasUnit',
    leaf: TITLE,
    bad: (s) => /[（(](毫秒|秒|分钟|小时|天|封|条|美元)[）)]$/.test(s),
    use: '单位放在输入框后面'
  },
  {
    id: 'titleSaysEnable',
    leaf: /^label$/,
    bad: (s) => /^(启用|开启)/.test(s),
    use: '写打开后会发生什么，不写「启用」'
  },
  {
    id: 'symbolForWord',
    leaf: /./,
    bad: (s) => /≠| = /.test(s),
    use: '用文字，不用等号、不等号'
  },
  { id: 'formalYou', leaf: /./, bad: (s) => /您/.test(s), use: '称呼用「你」' }
]

function flatten(
  node: unknown,
  path: string,
  out: Array<[string, string]>
): Array<[string, string]> {
  if (typeof node === 'string') out.push([path, node])
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node))
      flatten(value, path ? `${path}.${key}` : key, out)
  }
  return out
}

function collectViolations(entries: ReadonlyArray<[string, string]>): string[] {
  return entries
    .flatMap(([key, text]) => {
      const leaf = key.slice(key.lastIndexOf('.') + 1)
      return RULES.filter((r) => r.leaf.test(leaf) && !r.skip?.test(key) && r.bad(text)).map(
        (r) => `${r.id} ${key}`
      )
    })
    .sort()
}

const entries = flatten(loadLocaleDict('zh-CN'), '', []).filter(([key]) =>
  key.startsWith('settings.')
)

describe('settings copy', () => {
  test('读到了设置文案（读不到时下面的检查会恒真）', () => {
    expect(entries.length).toBeGreaterThan(1500)
  })

  test('检查本身能抓到违例，也不误伤合规写法', () => {
    expect(
      collectViolations([
        ['a.label', '启用告警'],
        ['b.label', '检查间隔（秒）'],
        ['c.title', '日历。'],
        ['d.helper', '每隔多久检查一次'],
        ['e.helper', '默认开启。'],
        ['f.helper', '保存即生效。'],
        ['g.helper', `${'字'.repeat(60)}。`],
        ['h.meta', '您的账号 ≠ 登录名']
      ])
    ).toEqual([
      'formalYou h.meta',
      'helpNeedsPeriod d.helper',
      'helpSaysDefault e.helper',
      'helpSaysRestart f.helper',
      'helpTooLong g.helper',
      'symbolForWord h.meta',
      'titleHasPeriod c.title',
      'titleHasUnit b.label',
      'titleSaysEnable a.label'
    ])
    expect(
      collectViolations([
        ['a.label', '把重要邮件推送到飞书'],
        ['a.helper', '重新打开 MailAgent 后生效。'],
        ['b.helper', '留空时使用默认模型。'],
        ['c.title', '邮件账户（只读）']
      ])
    ).toEqual([])
  })

  test('没有新的违例', () => {
    const known = new Set(baseline)
    const hint = RULES.map((r) => `${r.id}：${r.use}`).join('\n')
    expect(
      collectViolations(entries).filter((v) => !known.has(v)),
      `按 frontend/DESIGN.md 第 10 节改：\n${hint}`
    ).toEqual([])
  })

  test('基线里没有已经改好的条目', () => {
    const actual = new Set(collectViolations(entries))
    expect(
      baseline.filter((v) => !actual.has(v)),
      '这些条目已经改好了，从 settingsCopy.baseline.json 里删掉'
    ).toEqual([])
    expect(new Set(baseline).size).toBe(baseline.length)
  })
})
