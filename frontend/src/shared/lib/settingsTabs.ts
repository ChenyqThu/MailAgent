// `/settings?tab=` 的枚举单源（Phase 2 收敛为 8+1 个分组清晰的 Tab，并保留旧 URL 参数重定）。
//
// 零依赖叶子模块：通知落地（notifications/navigation.ts）、导航注册（navigation/registry.ts）、
// 路由（router-instance.tsx）均只从这里 import。

export const SETTINGS_TABS = [
  'general',
  'accounts',
  'phone',
  'ai',
  'connectors',
  'matters',
  'notifications',
  'integrations',
  'realtime',
  'labs'
] as const

export type SettingsTab = (typeof SETTINGS_TABS)[number]

export type LegacySettingsTab = 'sync' | 'mcp' | 'remote' | 'island'

export const LEGACY_SETTINGS_TAB_MAP: Readonly<Record<LegacySettingsTab, SettingsTab>> = {
  sync: 'accounts',
  mcp: 'connectors',
  remote: 'realtime',
  island: 'general'
}

/** 设置页里可以直接跳过去的位置（AI 页的在 settings/aiTabAnchors）。值即 DOM id。 */
export const SETTINGS_ANCHORS = {
  /** 当前分节的开头，给没有更细落点的搜索结果用。 */
  page: 'settings-page',
  tabWorkspace: 'settings-general-tab-workspace',
  updates: 'settings-general-updates',
  autoDownload: 'settings-general-auto-download',
  signature: 'settings-accounts-signature',
  sync: 'settings-accounts-sync',
  folderSync: 'settings-accounts-folder-sync',
  historySync: 'settings-accounts-history-sync',
  notion: 'settings-accounts-notion',
  teams: 'settings-accounts-teams',
  phoneRelay: 'settings-phone-relay',
  notificationsDesktop: 'settings-notifications-desktop',
  mailNotify: 'settings-notifications-mail',
  meetingNotify: 'settings-notifications-meeting',
  attachmentOcr: 'settings-integrations-attachment-ocr',
  cliKey: 'settings-integrations-cli-key',
  keepAlive: 'settings-realtime-keep-alive',
  logLevel: 'settings-realtime-log-level',
  dataLocation: 'settings-realtime-data-location',
  remote: 'settings-realtime-remote',
  librarySemantic: 'settings-realtime-library-semantic',
  mcp: 'settings-connectors-mcp',
  mattersAutonomy: 'settings-matters-autonomy'
} as const

/** 「模型与 AI」各小节的锚点。值即 DOM id；`skillPacks` 和 `execPolicy` 的旧值已被外部链接使用，不能改名。 */
export const AI_TAB_ANCHOR_IDS = {
  modelServices: 'settings-ai-model-services',
  privacyMask: 'settings-ai-privacy-mask',
  usage: 'settings-ai-usage',
  gateway: 'settings-ai-gateway',
  translate: 'settings-ai-translate',
  imageGenModel: 'settings-ai-image-gen-model',
  cache: 'settings-ai-cache',
  autoTitle: 'settings-ai-auto-title',
  teamsDigest: 'settings-ai-teams-digest',
  autoCompact: 'settings-ai-auto-compact',
  approval: 'settings-ai-approval',
  skills: 'settings-ai-skills',
  connectors: 'settings-ai-connectors',
  imFeishu: 'settings-ai-im-feishu',
  systemCapabilities: 'settings-ai-system-capabilities',
  skillPacks: 'settings-skill-packs',
  memory: 'settings-ai-memory',
  userMdCompile: 'settings-ai-user-md-compile',
  memoryCaptureModel: 'settings-ai-memory-capture-model',
  standingDocs: 'settings-ai-standing-docs',
  execPolicy: 'settings-exec-policy'
} as const

/** 单个模型服务商那一行的锚点前缀，后面接服务商 id。 */
export const LLM_PROVIDER_ANCHOR_PREFIX = 'settings-ai-llm-provider-'

export const LEGACY_SETTINGS_ANCHOR_MAP: Readonly<Record<LegacySettingsTab, string>> = {
  sync: SETTINGS_ANCHORS.sync,
  mcp: SETTINGS_ANCHORS.mcp,
  remote: SETTINGS_ANCHORS.remote,
  island: SETTINGS_ANCHORS.updates
}

/** 非法/缺失值归 'general'，旧版独立 tab 自动重定向到合并后的目标分节。 */
export function clampSettingsTab(value: unknown): SettingsTab {
  if (typeof value !== 'string') return 'general'
  if ((SETTINGS_TABS as readonly string[]).includes(value)) {
    return value as SettingsTab
  }
  if (value in LEGACY_SETTINGS_TAB_MAP) {
    return LEGACY_SETTINGS_TAB_MAP[value as LegacySettingsTab]
  }
  return 'general'
}

export function legacyAnchorForTab(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value in LEGACY_SETTINGS_ANCHOR_MAP) {
    return LEGACY_SETTINGS_ANCHOR_MAP[value as LegacySettingsTab]
  }
  return undefined
}
