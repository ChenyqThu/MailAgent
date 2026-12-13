import { describe, expect, test } from 'vitest'

import {
  ALLOW_CJK_IN_EN,
  GLOSSARY,
  GLOSSARY_EXEMPT_KEYS,
  KEY_LEAF_CONVENTIONS,
  type GlossaryLocale
} from '@shared/i18n/glossary'

import { loadLocaleDict } from '../helpers/loadLocale'

/**
 * 术语闸：文案里不出现已经弃用的叫法，cancel / retry / reload 这几个键名只表示一个意思，
 * en-US 里不出现汉字。词表在 src/shared/i18n/glossary.ts。
 *
 * KNOWN_VIOLATIONS 是还没清掉的存量，只许删不许加：修掉一条就从表里删掉它，
 * 表里有、实际已经没有的条目也会报错。新写的文案碰到这里的检查，直接按「推荐」改。
 */
const KNOWN_VIOLATIONS: readonly string[] = [
  'backend en-US/admin.healthRow.backend',
  'backend en-US/agents.reports.failedHint',
  'backend en-US/agents.reportsMaster.hint',
  'backend en-US/chat.empty.noBackend',
  'backend en-US/chat.error.modelUnsupported',
  'backend en-US/sessions.filterLabel',
  'backend en-US/sessions.noMatchHint',
  'backend zh-CN/admin.healthRow.backend',
  'backend zh-CN/agents.reportsMaster.hint',
  'backend zh-CN/chat.empty.noBackend',
  'backend zh-CN/sessions.filterLabel',
  'backend zh-CN/sessions.noMatchHint',
  'cancelLeaf en-US/chat.agentCallCard.cancel',
  'cancelLeaf en-US/chat.approvalShell.cancel',
  'cancelLeaf en-US/matters.dispatch.cancel',
  'cancelLeaf en-US/settings.accounts.notion.oauth.select.cancel',
  'cancelLeaf en-US/settings.connectors.cancel',
  'cancelLeaf en-US/today.dispatch.cancel',
  'cancelLeaf zh-CN/chat.agentCallCard.cancel',
  'cancelLeaf zh-CN/chat.approvalShell.cancel',
  'cancelLeaf zh-CN/matters.dispatch.cancel',
  'cancelLeaf zh-CN/settings.accounts.notion.oauth.select.cancel',
  'cancelLeaf zh-CN/settings.connectors.cancel',
  'cancelLeaf zh-CN/today.dispatch.cancel',
  'cancelWait en-US/settings.connectors.cancel',
  'cancelWait zh-CN/settings.connectors.cancel',
  'db en-US/admin.dbSize',
  'db en-US/admin.dbVersion',
  'db en-US/admin.healthRow.dbDown',
  'db en-US/admin.healthRow.dbVersion',
  'db zh-CN/admin.dbSize',
  'db zh-CN/admin.dbVersion',
  'db zh-CN/admin.healthRow.dbDown',
  'db zh-CN/admin.healthRow.dbVersion',
  'dispatchProfile zh-CN/matters.dispatch.profile',
  'docsPath en-US/settings.imFeishu.credential.platformHint',
  'docsPath zh-CN/settings.imFeishu.credential.platformHint',
  'header zh-CN/settings.providers.headers.deleteAria',
  'header zh-CN/settings.providers.headers.deleteFailed',
  'header zh-CN/settings.providers.headers.deleted',
  'header zh-CN/settings.providers.headers.incrementalHint',
  'header zh-CN/settings.providers.headers.keyPlaceholder',
  'header zh-CN/settings.providers.headers.label',
  'header zh-CN/settings.providers.headers.reenterHint',
  'header zh-CN/settings.providers.headers.updated',
  'minutesShort en-US/admin.outboxAge.gt_30m',
  'minutesShort en-US/admin.outboxAge.lt_1m',
  'minutesShort en-US/admin.outboxAge.lt_30m',
  'minutesShort en-US/admin.outboxAge.lt_5m',
  'minutesShort zh-CN/admin.outboxAge.gt_30m',
  'minutesShort zh-CN/admin.outboxAge.lt_1m',
  'minutesShort zh-CN/admin.outboxAge.lt_30m',
  'minutesShort zh-CN/admin.outboxAge.lt_5m',
  'notionSync zh-CN/calendar.recurring.replayNoUid',
  'notionSync zh-CN/calendar.recurring.replayTitle',
  'notionSync zh-CN/calendar.replay',
  'notionSync zh-CN/calendar.replayFail',
  'notionSync zh-CN/calendar.replayOk',
  'notionSync zh-CN/calendar.subtitle',
  'notionSync zh-CN/settings.accounts.notion.oauth.doneDetail',
  'notionSync zh-CN/settings.accounts.notion.oauth.remove.description',
  'notionSync zh-CN/settings.sync.dateMode.helper',
  'notionSync zh-CN/settings.sync.startDate.helper',
  'notionSync zh-CN/settings.sync.window.helper',
  'notionSync zh-CN/toolbarToast.llmFailNotSynced',
  'notionSyncFailed en-US/emailList.filter.failed',
  'notionSyncFailed en-US/emailRow.syncFailed',
  'notionSyncFailed zh-CN/emailList.filter.failed',
  'notionSyncFailed zh-CN/emailRow.syncFailed',
  'reloadLeaf zh-CN/matters.agentConfig.reload',
  'reloadOld zh-CN/library.history.conflictBody',
  'reloadOld zh-CN/matters.agentConfig.reload',
  'reloadValue zh-CN/matters.error.retry',
  'retryInLoadHint zh-CN/admin.loadErrorHint',
  'retryInLoadHint zh-CN/calendar.error.hint',
  'retryInLoadHint zh-CN/llm.errorHint',
  'retryLeaf zh-CN/matters.create.research.retry',
  'retryLeaf zh-CN/matters.error.retry',
  'retryLeaf zh-CN/palette.email.retry',
  'tryAgain zh-CN/agents.reports.failedHint',
  'tryAgain zh-CN/calendar.empty.syncFailedHint',
  'tryAgain zh-CN/contacts.toast.saveFailedKept',
  'tryAgain zh-CN/emailDetail.remoteImages.loadFailed',
  'tryAgain zh-CN/library.agent.conflictRetryNote',
  'tryAgain zh-CN/matters.runs.startConflict',
  'tryAgain zh-CN/toolbarToast.draftFailMail',
  'unlinkOld zh-CN/matters.resource.unlinkedNoDelete'
]

const LOCALES: readonly GlossaryLocale[] = ['zh-CN', 'en-US']

function flatten(node: unknown, path: string, out: Map<string, string>): Map<string, string> {
  if (typeof node === 'string') out.set(path, node)
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node))
      flatten(value, path ? `${path}.${key}` : key, out)
  }
  return out
}

type Dict = ReadonlyMap<string, string>

const dicts = new Map<GlossaryLocale, Dict>(
  LOCALES.map((locale) => [locale, flatten(loadLocaleDict(locale), '', new Map())])
)

function collectViolations(source: ReadonlyMap<GlossaryLocale, Dict>): string[] {
  const entries = (locale: GlossaryLocale): Array<[string, string]> =>
    [...(source.get(locale) ?? new Map<string, string>())].filter(
      ([key]) => !GLOSSARY_EXEMPT_KEYS.some((re) => re.test(key))
    )
  const found: string[] = []
  for (const { banned } of GLOSSARY) {
    for (const term of banned) {
      for (const [key, value] of entries(term.locale)) {
        if (term.scope && !term.scope.test(key)) continue
        if (term.allowKeys?.includes(key)) continue
        if (term.pattern.test(value)) found.push(`${term.id} ${term.locale}/${key}`)
      }
    }
  }
  for (const rule of KEY_LEAF_CONVENTIONS) {
    for (const [key, value] of entries(rule.locale)) {
      if (rule.allowKeys?.includes(key)) continue
      const leaf = key.slice(key.lastIndexOf('.') + 1)
      const broken =
        rule.direction === 'leafToValue'
          ? rule.leaf.test(leaf) && !rule.value.test(value)
          : rule.value.test(value) && !rule.leaf.test(leaf)
      if (broken) found.push(`${rule.id} ${rule.locale}/${key}`)
    }
  }
  for (const [key, value] of entries('en-US')) {
    if (/[\u3400-\u9fff]/.test(value) && !ALLOW_CJK_IN_EN.includes(key)) {
      found.push(`cjkInEn en-US/${key}`)
    }
  }
  return found.sort()
}

describe('i18n glossary', () => {
  test('locale 拍平后的规模正常（解析失效时下面的检查会恒真）', () => {
    for (const locale of LOCALES) expect(dicts.get(locale)!.size).toBeGreaterThan(3000)
    expect(dicts.get('zh-CN')!.get('common.reload')).toBe('重新加载')
    expect(dicts.get('zh-CN')!.get('common.retry')).toBe('重试')
  })

  test('检查本身能抓到违例', () => {
    const sample = new Map<GlossaryLocale, Dict>([
      [
        'zh-CN',
        new Map([
          ['x.cancel', '取消派发'],
          ['y.cancel', '取消'],
          ['x.retry', '重新加载'],
          ['x.status', '后端不可用'],
          ['emailRow.state', '同步失败'],
          ['calendar.state', '同步失败'],
          ['x.hintTechnical', 'DB 版本']
        ])
      ],
      [
        'en-US',
        new Map([
          ['x.lang', '中文'],
          ['palette.lang.zh', '中']
        ])
      ]
    ])
    expect(collectViolations(sample)).toEqual([
      'backend zh-CN/x.status',
      'cancelLeaf zh-CN/x.cancel',
      'cjkInEn en-US/x.lang',
      'notionSyncFailed zh-CN/emailRow.state',
      'reloadValue zh-CN/x.retry',
      'retryLeaf zh-CN/x.retry'
    ])
  })

  test('没有新的违例', () => {
    const known = new Set(KNOWN_VIOLATIONS)
    const fresh = collectViolations(dicts).filter((v) => !known.has(v))
    expect(
      fresh,
      '这些文案用了弃用的叫法或违反键名约定，按 src/shared/i18n/glossary.ts 的推荐改'
    ).toEqual([])
  })

  test('已知违例表里没有已经修掉的条目', () => {
    const actual = new Set(collectViolations(dicts))
    const stale = KNOWN_VIOLATIONS.filter((v) => !actual.has(v))
    expect(stale, '这些条目已经修掉了，从 KNOWN_VIOLATIONS 里删掉').toEqual([])
    expect(new Set(KNOWN_VIOLATIONS).size).toBe(KNOWN_VIOLATIONS.length)
  })
})
