// 设置的子页：每个大类拆成哪几页、地址栏参数落到哪一页、每个锚点在哪一页。
//
// 零依赖叶子模块（只引同目录的 settingsTabs），路由、左列、设置搜索和 AI 网关都从这里读。
// 地址形如 `/settings?tab=ai&section=rules&anchor=settings-exec-policy`。

import {
  AI_TAB_ANCHOR_IDS,
  clampSettingsTab,
  legacyAnchorForTab,
  LLM_PROVIDER_ANCHOR_PREFIX,
  SETTINGS_ANCHORS,
  SETTINGS_TABS,
  type SettingsTab
} from './settingsTabs'

/** 顺序就是左列的显示顺序；点大类时打开它的第一页。只有一页的大类在左列不展开。 */
export const SETTINGS_PAGES = {
  general: ['appearance', 'body', 'tabs', 'about'],
  accounts: ['mail', 'folders', 'sync', 'teams', 'notion', 'signature'],
  phone: ['phone'],
  ai: ['models', 'providers', 'privacy', 'rules', 'skills', 'memory', 'capabilities', 'feishu'],
  connectors: ['connectors', 'tools', 'mcp'],
  matters: ['autonomy', 'proactive', 'routines', 'shared'],
  notifications: ['system', 'scenarios', 'feishu'],
  integrations: ['kos', 'attachments'],
  realtime: ['library', 'live', 'remote'],
  labs: ['labs']
} as const satisfies Record<SettingsTab, readonly string[]>

export type SettingsPageOf<T extends SettingsTab> = (typeof SETTINGS_PAGES)[T][number]

/** 地址栏 `section` 的取值。同名的页（例如两个 `feishu`）靠 `tab` 区分。 */
export type SettingsSection = SettingsPageOf<SettingsTab>

/** 一页的完整标识，例如 `ai/rules`。 */
export type SettingsPageId = {
  [T in SettingsTab]: `${T}/${SettingsPageOf<T>}`
}[SettingsTab]

type AnchorId =
  | Exclude<(typeof SETTINGS_ANCHORS)[keyof typeof SETTINGS_ANCHORS], typeof SETTINGS_ANCHORS.page>
  | (typeof AI_TAB_ANCHOR_IDS)[keyof typeof AI_TAB_ANCHOR_IDS]

/** 每个锚点所在的页。新增锚点时漏写这里，编译就过不去。 */
export const SETTINGS_ANCHOR_PAGE: Readonly<Record<AnchorId, SettingsPageId>> = {
  [SETTINGS_ANCHORS.tabWorkspace]: 'general/tabs',
  [SETTINGS_ANCHORS.updates]: 'general/about',
  [SETTINGS_ANCHORS.autoDownload]: 'general/about',
  [SETTINGS_ANCHORS.keepAlive]: 'accounts/mail',
  [SETTINGS_ANCHORS.signature]: 'accounts/signature',
  [SETTINGS_ANCHORS.sync]: 'accounts/sync',
  [SETTINGS_ANCHORS.folderSync]: 'accounts/folders',
  [SETTINGS_ANCHORS.historySync]: 'accounts/sync',
  [SETTINGS_ANCHORS.notion]: 'accounts/notion',
  [SETTINGS_ANCHORS.teams]: 'accounts/teams',
  [SETTINGS_ANCHORS.phoneRelay]: 'phone/phone',
  [SETTINGS_ANCHORS.notificationsDesktop]: 'notifications/system',
  [SETTINGS_ANCHORS.mailNotify]: 'notifications/scenarios',
  [SETTINGS_ANCHORS.meetingNotify]: 'notifications/scenarios',
  [SETTINGS_ANCHORS.attachmentOcr]: 'integrations/attachments',
  [SETTINGS_ANCHORS.cliKey]: 'integrations/attachments',
  [SETTINGS_ANCHORS.logLevel]: 'realtime/live',
  [SETTINGS_ANCHORS.dataLocation]: 'realtime/live',
  [SETTINGS_ANCHORS.remote]: 'realtime/remote',
  [SETTINGS_ANCHORS.librarySemantic]: 'realtime/library',
  [SETTINGS_ANCHORS.mcp]: 'connectors/mcp',
  [SETTINGS_ANCHORS.mattersAutonomy]: 'matters/autonomy',
  [AI_TAB_ANCHOR_IDS.modelServices]: 'ai/providers',
  [AI_TAB_ANCHOR_IDS.privacyMask]: 'ai/privacy',
  [AI_TAB_ANCHOR_IDS.usage]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.gateway]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.translate]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.imageGenModel]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.cache]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.autoTitle]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.teamsDigest]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.autoCompact]: 'ai/models',
  [AI_TAB_ANCHOR_IDS.approval]: 'ai/rules',
  [AI_TAB_ANCHOR_IDS.execPolicy]: 'ai/rules',
  [AI_TAB_ANCHOR_IDS.skills]: 'ai/skills',
  [AI_TAB_ANCHOR_IDS.skillPacks]: 'ai/skills',
  [AI_TAB_ANCHOR_IDS.memory]: 'ai/memory',
  [AI_TAB_ANCHOR_IDS.userMdCompile]: 'ai/memory',
  [AI_TAB_ANCHOR_IDS.memoryCaptureModel]: 'ai/memory',
  [AI_TAB_ANCHOR_IDS.standingDocs]: 'ai/memory',
  [AI_TAB_ANCHOR_IDS.systemCapabilities]: 'ai/capabilities',
  [AI_TAB_ANCHOR_IDS.connectors]: 'ai/capabilities',
  [AI_TAB_ANCHOR_IDS.imFeishu]: 'ai/feishu'
}

/** 锚点所在的页；不认识的锚点返回 undefined。 */
export function settingsPageForAnchor(anchor: string): SettingsPageId | undefined {
  if (anchor.startsWith(LLM_PROVIDER_ANCHOR_PREFIX)) return 'ai/providers'
  return (SETTINGS_ANCHOR_PAGE as Readonly<Record<string, SettingsPageId>>)[anchor]
}

export function settingsPageId(tab: SettingsTab, section: SettingsSection): SettingsPageId {
  return `${tab}/${section}` as SettingsPageId
}

export function splitSettingsPageId(id: SettingsPageId): {
  tab: SettingsTab
  section: SettingsSection
} {
  const slash = id.indexOf('/')
  return {
    tab: id.slice(0, slash) as SettingsTab,
    section: id.slice(slash + 1) as SettingsSection
  }
}

/** i18n key 约定统一为 `settings.tabs.<tab>`（抽成函数防三处消费方手拼漂移）。 */
export function settingsTabLabelKey(tab: SettingsTab): string {
  return `settings.tabs.${tab}`
}

/** 子页名称和一句说明，左列、页头、搜索和历史菜单共用。 */
export function settingsPageTitleKey(page: SettingsPageId): string {
  return `settings.pages.${page.replace('/', '.')}.title`
}

export function settingsPageIntroKey(page: SettingsPageId): string {
  return `settings.pages.${page.replace('/', '.')}.intro`
}

/** 全部子页，按左列的顺序。 */
export const ALL_SETTINGS_PAGES: readonly SettingsPageId[] = SETTINGS_TABS.flatMap((tab) =>
  SETTINGS_PAGES[tab].map((section) => settingsPageId(tab, section))
)

export interface SettingsLocation {
  tab: SettingsTab
  section: SettingsSection
  anchor?: string
}

/**
 * 地址栏参数 → 打开哪一页、滚到哪里。依次看：锚点在哪一页、`section`、连接器页的
 * `item`，都没有就是该大类的第一页。锚点优先，因为它只存在于自己那一页。
 */
export function resolveSettingsLocation(search: {
  tab?: unknown
  section?: unknown
  anchor?: unknown
  item?: unknown
}): SettingsLocation {
  const anchor =
    typeof search.anchor === 'string' && search.anchor.length > 0
      ? search.anchor
      : legacyAnchorForTab(search.tab)
  const anchorPage = anchor === undefined ? undefined : settingsPageForAnchor(anchor)
  if (anchorPage !== undefined) return { ...splitSettingsPageId(anchorPage), anchor }

  const tab = clampSettingsTab(search.tab)
  const pages: readonly SettingsSection[] = SETTINGS_PAGES[tab]
  const section =
    pages.find((page) => page === search.section) ??
    (tab === 'connectors' && typeof search.item === 'string' && search.item.startsWith('builtin:')
      ? 'tools'
      : pages[0])
  return { tab, section, ...(anchor === undefined ? {} : { anchor }) }
}
