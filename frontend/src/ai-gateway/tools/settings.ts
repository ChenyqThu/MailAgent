// settings_search —— 告诉用户某个设置在哪一页、那一页管什么。
//
// 内容全部取自设置页自己的目录（settingsSearchIndex / settingsPages）和中英两份 settings.json，
// 页面改名、搬家时这里跟着变，不另存一份说明。
//
// 🔴 不接 domain client，也不读配置：结果里没有任何设置的当前值。目录的 keywords 里有环境变量名，
//    只用来匹配，不能放进结果。
// 只在 owner 的主对话里注册（tools/index.ts）；class read，不审批，不受技能开关影响。

import type { Tool } from 'ai'
import type { TFunction } from 'i18next'
import { z } from 'zod'

import {
  searchSettingsItems,
  type SettingsSearchEntry
} from '@shared/components/settings/settingsSearchIndex'
import enSettings from '@shared/i18n/locales/en-US/settings.json'
import zhSettings from '@shared/i18n/locales/zh-CN/settings.json'
import {
  ALL_SETTINGS_PAGES,
  settingsPageIntroKey,
  settingsPageTitleKey,
  settingsTabLabelKey,
  splitSettingsPageId,
  type SettingsPageId
} from '@shared/lib/settingsPages'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { auditedReadTool, type GatewayToolAuditCollector } from './types'

/** 🔴 必须是带引号的字面量：eval 目录的闸靠正则从这里取名字。 */
export const GATEWAY_SETTINGS_TOOL_NAMES = ['settings_search'] as const

const DEFAULT_LIMIT = 5
const MAX_LIMIT = 10

const settingsSearchSchema = z.object({
  query: z
    .string()
    .max(100)
    .optional()
    .describe(
      'One short keyword in Chinese or English, for example "签名" or "sync". ' +
        'Omit it to list every settings page.'
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .optional()
    .describe(`Maximum pages to return (default ${DEFAULT_LIMIT}).`)
})

type Translate = (key: string) => string

function translator(locale: object): Translate {
  return (key) =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], locale) as string
}

const zh = translator(zhSettings)
const en = translator(enSettings)

const EVERYTHING = new Set([...ALL_SETTINGS_PAGES, SETTINGS_ANCHORS.keepAlive])

/** 不是人人都看得到的页。条件以 useVisibleSettingsPages 为准，两边由
 *  tests/components/settings/SettingsSearchTool.test.tsx 对账。 */
function pageShownWhen(page: SettingsPageId): string | undefined {
  if (splitSettingsPageId(page).tab === 'matters') return '开启了事项功能时才有这一页'
  if (page === 'phone/phone') return '只有桌面应用里有这一页，网页版没有'
  if (page === 'accounts/folders') return '用 DavMail 收信时才有这一页'
  if (page === 'ai/providers' || page === 'ai/privacy') return '开启了模型服务商功能时才有这一页'
  return undefined
}

function itemShownWhen(entry: SettingsSearchEntry): string | undefined {
  return entry.anchorId === SETTINGS_ANCHORS.keepAlive
    ? '用这台电脑上的邮件应用（Mail.app）收信时才有这一项'
    : undefined
}

/** 只有一页的大类在左列不展开，位置写到大类为止。 */
function pathOf(page: SettingsPageId, t: Translate): string {
  const tab = t(settingsTabLabelKey(splitSettingsPageId(page).tab))
  const title = t(settingsPageTitleKey(page))
  return [t('settings.title'), tab, ...(title === tab ? [] : [title])].join(' → ')
}

function locationOf(page: SettingsPageId): { path: string; path_en: string; shown_when?: string } {
  const shownWhen = pageShownWhen(page)
  return {
    path: pathOf(page, zh),
    path_en: pathOf(page, en),
    ...(shownWhen ? { shown_when: shownWhen } : {})
  }
}

/** 先按中文界面搜，没命中再按英文界面搜：关键词两边共用，页名和说明只有各自的语言。 */
function search(query: string): SettingsSearchEntry[] {
  const hits = searchSettingsItems(query, EVERYTHING, zh as TFunction)
  return hits.length > 0 ? hits : searchSettingsItems(query, EVERYTHING, en as TFunction)
}

export function createSettingsTools(
  collector: GatewayToolAuditCollector = []
): Record<string, Tool> {
  const settings_search = auditedReadTool(
    {
      name: 'settings_search',
      description:
        'Find where a setting of this app (MailAgent) is. Use it when the user asks where or how ' +
        'to change the way the app or you behave (for example how often mail syncs, when you must ' +
        'ask before acting, the email signature), and before you send the user to any settings ' +
        'page. It only knows where a setting is and what its page is for. It does not know the ' +
        'current value of any setting and cannot change one, so do not claim either from this ' +
        'result. Search with one short keyword, not a whole sentence. Each result has the page ' +
        'location in the Chinese interface (path) and in the English interface (path_en): give ' +
        'the user the one in the language they are using, copied exactly, as plain text and not ' +
        'as a link. about says what the page is for, and matched_settings names the settings on ' +
        'that page that matched. shown_when means the page or setting exists only under that ' +
        'condition, which this tool cannot check, so pass the condition on to the user. total is ' +
        'the number of matching pages, which can be more than were returned. When nothing ' +
        'matches or query is omitted, results is empty and pages lists every settings page: pick ' +
        'the closest one, and search its name if you need to know what it covers.',
      inputSchema: settingsSearchSchema,
      run: async (input) => {
        const query = input.query?.trim() ?? ''
        const hits = query ? search(query) : []
        const pages = [...new Set(hits.map((hit) => hit.page))]
        if (pages.length === 0) {
          return { total: 0, results: [], pages: ALL_SETTINGS_PAGES.map(locationOf) }
        }
        return {
          total: pages.length,
          results: pages.slice(0, input.limit ?? DEFAULT_LIMIT).map((page) => {
            const items = hits.filter((hit) => hit.kind === 'item' && hit.page === page)
            return {
              ...locationOf(page),
              about: zh(settingsPageIntroKey(page)),
              ...(items.length > 0
                ? {
                    matched_settings: items.map((item) => {
                      const shownWhen = itemShownWhen(item)
                      return {
                        name: zh(item.titleKey),
                        name_en: en(item.titleKey),
                        ...(shownWhen ? { shown_when: shownWhen } : {})
                      }
                    })
                  }
                : {})
            }
          })
        }
      }
    },
    collector
  )
  return { settings_search }
}
