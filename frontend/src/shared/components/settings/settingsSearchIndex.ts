// Phase 2 — 全局设置搜索索引（⌘F 快速跳转到 8+1 Tab、子 section 与 envKey）。
//
// 纯数据 + 纯检索函数，不依赖 React 或 router，供 SettingsSearchBar 与单测直接复用。

import type { TFunction } from 'i18next'

import { SETTINGS_ANCHORS, type SettingsTab } from '@shared/lib/settingsTabs'

import { AI_TAB_ANCHOR_IDS } from './aiTabAnchors'

export interface SettingsSearchEntry {
  id: string
  tab: SettingsTab
  section?: 'connectors' | 'mcp'
  anchorId?: string
  /** 显示名的 i18n key；显示一律走 `settingsEntryTitle`，`title` 是兜底兼中文搜索词。 */
  titleKey: string
  title: string
  /** 只参与匹配，不显示：中英两种说法、环境变量名。 */
  keywords: readonly string[]
}

export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchEntry[] = [
  // ── 通用与外观 ──
  {
    id: 'general-appearance',
    tab: 'general',
    titleKey: 'settings.appearance',
    title: '外观、语言与主题',
    keywords: [
      'general',
      'appearance',
      'theme',
      'accent',
      'app icon',
      'dock icon',
      'language',
      'surface',
      'frosted',
      'solid',
      'font',
      'diagnostics',
      'dark mode',
      'light mode',
      '外观',
      '主题',
      '深色',
      '浅色',
      '暗色',
      '夜间',
      '强调色',
      '应用图标',
      '程序坞图标',
      '语言',
      '窗口材质',
      '磨砂',
      '实色',
      '字体',
      '诊断'
    ]
  },
  {
    id: 'general-tab-workspace',
    tab: 'general',
    anchorId: SETTINGS_ANCHORS.tabWorkspace,
    titleKey: 'settings.general.tabWorkspace.title',
    title: '标签工作区',
    keywords: [
      'Tab workspace',
      'body typography',
      'workspace',
      'tabs',
      'typography',
      'body',
      'font size',
      'line height',
      'line spacing',
      '标签',
      '工作区',
      '正文',
      '字号',
      '字体大小',
      '行距',
      '行间距'
    ]
  },
  {
    id: 'general-updates',
    tab: 'general',
    anchorId: SETTINGS_ANCHORS.updates,
    titleKey: 'settings.update.heading',
    title: '应用更新',
    keywords: ['update', 'updater', 'release', 'about', 'version', '更新', '关于', '版本']
  },
  {
    id: 'general-auto-download',
    tab: 'general',
    anchorId: SETTINGS_ANCHORS.autoDownload,
    titleKey: 'settings.update.autoDownload',
    title: '自动下载更新',
    keywords: ['auto download', 'update', '自动更新']
  },

  // ── 账户与同步 ──
  {
    id: 'accounts-signature',
    tab: 'accounts',
    anchorId: SETTINGS_ANCHORS.signature,
    titleKey: 'settings.accounts.signature.title',
    title: '邮件签名',
    keywords: ['signature', 'sign-off', '签名', '落款']
  },
  {
    id: 'accounts-mail-source',
    tab: 'accounts',
    titleKey: 'settings.accounts.source.title',
    title: '邮件账户与 DavMail',
    keywords: [
      'accounts',
      'email',
      'imap',
      'smtp',
      'caldav',
      'davmail',
      'oauth',
      'USER_EMAIL',
      'DAVMAIL_HOST',
      'DAVMAIL_IMAP_PORT',
      'DAVMAIL_SMTP_PORT',
      'DAVMAIL_CALDAV_PORT',
      'MAIL_ACCOUNT_NAME',
      'SYNC_MAILBOXES',
      '邮箱',
      '账户',
      '邮件源'
    ]
  },
  {
    id: 'accounts-folder-sync',
    tab: 'accounts',
    anchorId: SETTINGS_ANCHORS.folderSync,
    titleKey: 'settings.folder.section.title',
    title: '自定义文件夹同步',
    keywords: ['folder', 'folders', 'custom folder', 'SYNC_FOLDERS', '文件夹', '自定义文件夹']
  },
  {
    id: 'accounts-history-sync',
    tab: 'accounts',
    anchorId: SETTINGS_ANCHORS.historySync,
    titleKey: 'settings.sync.history.title',
    title: '历史邮件',
    keywords: ['history', 'past mail', 'backfill', 'old mail', '历史邮件', '旧邮件', '补同步']
  },
  {
    id: 'accounts-sync-window',
    tab: 'accounts',
    anchorId: SETTINGS_ANCHORS.sync,
    titleKey: 'settings.sync.page.title',
    title: '邮件与日历同步频率',
    keywords: [
      'sync',
      'calendar',
      'radar',
      'poll',
      'SYNC_DATE_MODE',
      'SYNC_START_DATE',
      'SYNC_LOOKBACK_DAYS',
      'RADAR_POLL_INTERVAL',
      'REVERSE_SYNC_INTERVAL',
      'CALENDAR_SYNC_MODE',
      '同步',
      '日历',
      '轮询',
      '回溯天数'
    ]
  },
  {
    id: 'accounts-notion',
    tab: 'accounts',
    anchorId: SETTINGS_ANCHORS.notion,
    titleKey: 'settings.accounts.notion.title',
    title: 'Notion 数据库同步',
    keywords: ['notion', 'NOTION_TOKEN', 'EMAIL_DATABASE_ID', 'CALENDAR_DATABASE_ID', 'database']
  },
  {
    id: 'accounts-teams',
    tab: 'accounts',
    anchorId: SETTINGS_ANCHORS.teams,
    titleKey: 'settings.accounts.teams.title',
    title: 'Microsoft Teams',
    keywords: [
      'teams',
      'microsoft teams',
      'msteams',
      'teams-mcp-server',
      'retention',
      'read horizon',
      'sync',
      'Teams',
      '微软',
      '已读回执',
      '保留天数',
      '暂停同步'
    ]
  },

  // ── 模型与 AI ──
  {
    id: 'ai-providers',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.modelServices,
    titleKey: 'settings.providers.title',
    title: '模型服务商',
    keywords: [
      '模型服务',
      '429 Pool',
      'ai',
      'llm',
      'provider',
      'model',
      'openai',
      'anthropic',
      'claude',
      'gemini',
      'deepseek',
      'doubao',
      'volcengine',
      'ark',
      'ollama',
      'lmstudio',
      'openrouter',
      'groq',
      'mistral',
      'xai',
      'opencode',
      'api key',
      '429',
      'model catalog',
      '模型',
      '供应商',
      '密钥',
      '本地模型'
    ]
  },
  {
    id: 'ai-privacy-mask',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.privacyMask,
    titleKey: 'settings.privacyMask.title',
    title: '出站隐私脱敏',
    keywords: [
      'API Key',
      '身份证',
      '手机号',
      '邮箱',
      '自定义正则',
      'privacy',
      'pii',
      'mask',
      'redact',
      'placeholder',
      'regex',
      'secret',
      '隐私',
      '脱敏',
      '占位符',
      '正则',
      'Fail-Closed'
    ]
  },
  {
    id: 'ai-usage-dashboard',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.usage,
    titleKey: 'settings.usageDashboard.title',
    title: 'AI 用量与缓存命中率监控',
    keywords: [
      'Prompt Cache',
      'usage',
      'token',
      'cost',
      'cache',
      'hit rate',
      'probelog',
      'diagnostics',
      '用量',
      '成本',
      '缓存命中率',
      '账单',
      '探测日志'
    ]
  },
  {
    id: 'ai-gateway',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.gateway,
    titleKey: 'settings.ai.title',
    title: 'AI 网关与默认模型',
    keywords: [
      'gateway',
      'LLM_API_BASE',
      'LLM_API_KEY',
      '网关',
      'default model',
      'fallback model',
      '默认模型',
      '备用模型'
    ]
  },
  {
    id: 'ai-translate',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.translate,
    titleKey: 'settings.ai.translate.title',
    title: '翻译模型',
    keywords: ['translate', 'LLM_TRANSLATE_MODEL', 'LLM_TRANSLATE_BASE_URL', '翻译']
  },
  {
    id: 'ai-image-gen',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.imageGenModel,
    titleKey: 'settings.imageGenModel.title',
    title: '生图模型',
    keywords: ['Image generation model', 'provider', 'image', 'generation', '生图', '图片']
  },
  {
    id: 'ai-cache-title-compact',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.cache,
    titleKey: 'settings.search.items.aiCacheTitleCompact',
    title: '提示词缓存、自动标题与上下文压缩',
    keywords: [
      'Auto Compact',
      'cache',
      'prompt cache',
      'auto title',
      'compact',
      'token',
      '缓存',
      '标题',
      '压缩'
    ]
  },
  {
    id: 'ai-teams-digest',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.teamsDigest,
    titleKey: 'settings.ai.teamsDigest.title',
    title: 'Teams 未读对话摘要',
    keywords: [
      'teams',
      'digest',
      'unread',
      'summary',
      'haiku',
      'claude-haiku-5-5',
      '未读',
      '对话摘要',
      '未读对话摘要'
    ]
  },
  {
    id: 'ai-approval',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.approval,
    titleKey: 'settings.ai.approval.title',
    title: '审批方式',
    keywords: ['agent', 'approval', '审批', '自动执行']
  },
  {
    id: 'ai-memory',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.memory,
    titleKey: 'settings.memory.title',
    title: '记忆',
    keywords: ['memory', '记忆']
  },
  {
    id: 'ai-skills',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.skills,
    titleKey: 'settings.skills.title',
    title: '技能',
    keywords: ['skills', 'skill trust', '技能', '信任']
  },
  {
    id: 'ai-im-feishu',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.imFeishu,
    titleKey: 'settings.imFeishu.title',
    title: '飞书对话',
    keywords: ['Feishu IM', 'feishu', 'lark', '飞书', '飞书机器人', '绑定码', 'App Secret']
  },
  {
    id: 'ai-skill-packs',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.skillPacks,
    titleKey: 'settings.skillPacks.title',
    title: '技能包安装',
    keywords: ['skill pack', 'install skill', 'github', 'npm', '技能包', '安装技能']
  },
  {
    id: 'ai-standing-docs',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.standingDocs,
    titleKey: 'settings.standingDocs.title',
    title: '身份与记忆文档',
    keywords: ['Standing Docs', 'standing', 'user.md', 'soul', 'rules', 'memory.md', '身份', '文档']
  },
  {
    id: 'ai-exec-policy',
    tab: 'ai',
    anchorId: AI_TAB_ANCHOR_IDS.execPolicy,
    titleKey: 'settings.execPolicy.title',
    title: '自动化策略',
    keywords: ['Exec Policy', 'exec', 'allowlist', '执行策略', '白名单', '总是允许']
  },

  // ── 工具与 MCP ──
  {
    id: 'connectors-workbench',
    tab: 'connectors',
    section: 'connectors',
    titleKey: 'settings.connectorsTab.connectors',
    title: '工具与外部 MCP 连接器',
    keywords: [
      'Built-in Connectors',
      'Custom MCP Servers',
      'connectors',
      'tools',
      'stdio',
      'http',
      'mcp server',
      'plugin',
      '工具',
      '连接器',
      '外部工具'
    ]
  },
  {
    id: 'connectors-mcp-service',
    tab: 'connectors',
    section: 'mcp',
    anchorId: SETTINGS_ANCHORS.mcp,
    titleKey: 'settings.connectorsTab.mcp',
    title: '对外 MCP 服务与 API Keys',
    keywords: [
      'MCP Server',
      'Bearer Tokens',
      'Tool Scopes',
      'Audit Log',
      'mcp',
      'api key',
      'bearer',
      'scope',
      'audit',
      'server',
      '对外服务',
      '审计',
      '密钥'
    ]
  },

  // ── 事项 ──
  {
    id: 'matters-autonomy',
    tab: 'matters',
    anchorId: SETTINGS_ANCHORS.mattersAutonomy,
    titleKey: 'settings.autonomy.title',
    title: '放手程度',
    keywords: ['autonomy', 'careful', 'proactive', '谨慎', '主动', '免审批', '单独设置']
  },
  {
    id: 'matters-config',
    tab: 'matters',
    titleKey: 'settings.matters.title',
    title: '事项工作台',
    keywords: ['Matters workspace settings', 'matters', '事项']
  },

  // ── 通知与常驻 ──
  {
    id: 'notifications-feishu-alerts',
    tab: 'notifications',
    titleKey: 'settings.tabs.notifications',
    title: '通知与常驻',
    keywords: [
      'ALERT_LEVELS',
      'notifications',
      'feishu',
      'alert',
      'webhook',
      'FEISHU_NOTIFY_ENABLED',
      'FEISHU_APP_ID',
      'ALERT_ENABLED',
      'ALERT_FEISHU_WEBHOOK_URL',
      '通知',
      '飞书',
      '告警'
    ]
  },
  {
    id: 'notifications-desktop',
    tab: 'notifications',
    anchorId: SETTINGS_ANCHORS.notificationsDesktop,
    titleKey: 'settings.notifications.desktop.title',
    title: '系统通知与菜单栏',
    keywords: [
      'desktop notification',
      'system notification',
      'banner',
      'menu bar',
      'tray',
      'Dock',
      'badge',
      'permission',
      '系统通知',
      '桌面通知',
      '横幅',
      '菜单栏',
      '角标',
      '通知权限'
    ]
  },
  {
    id: 'notifications-mail',
    tab: 'notifications',
    anchorId: SETTINGS_ANCHORS.mailNotify,
    titleKey: 'settings.notifications.channels.mailTitle',
    title: '邮件通知',
    keywords: [
      'email alerts',
      'mail notification',
      'urgent',
      'important',
      '邮件通知',
      '紧急',
      '重要'
    ]
  },
  {
    id: 'notifications-meeting',
    tab: 'notifications',
    anchorId: SETTINGS_ANCHORS.meetingNotify,
    titleKey: 'settings.notifications.channels.meetingTitle',
    title: '会议提醒',
    keywords: [
      'meeting reminder',
      'meeting prep',
      'calendar alert',
      '会议提醒',
      '会前准备',
      '日程提醒'
    ]
  },

  // ── 知识库与集成 ──
  {
    id: 'integrations-kos',
    tab: 'integrations',
    titleKey: 'settings.integrations.kos.title',
    title: '知识大脑 (KOS) 与 OAuth',
    keywords: [
      'integrations',
      'kos',
      'MAILAGENT_KOS_CONSUMER_ENABLED',
      'KOS_MCP_BASE',
      '知识库',
      '集成'
    ]
  },
  {
    id: 'integrations-attachment-ocr',
    tab: 'integrations',
    anchorId: SETTINGS_ANCHORS.attachmentOcr,
    titleKey: 'settings.integrations.attachments.title',
    title: '附件处理',
    keywords: [
      'OCR',
      'attachment',
      'text recognition',
      'scanned PDF',
      'MAILAGENT_ATTACHMENT_OCR_ENABLED',
      '附件',
      '文字识别',
      '扫描件'
    ]
  },
  {
    id: 'integrations-stats',
    tab: 'integrations',
    anchorId: SETTINGS_ANCHORS.statsReport,
    titleKey: 'settings.integrations.stats.title',
    title: '运行统计上报',
    keywords: [
      'stats',
      'report',
      'dashboard',
      'STATS_REPORT_URL',
      'STATS_REPORT_TOKEN',
      'DASHBOARD_PASSWORD',
      '统计',
      '上报',
      '看板密码'
    ]
  },
  {
    id: 'integrations-cli-key',
    tab: 'integrations',
    anchorId: SETTINGS_ANCHORS.cliKey,
    titleKey: 'settings.integrations.cli.title',
    title: '命令行访问密钥',
    keywords: ['CLI', 'command line', 'api key', 'MAILAGENT_CLI_API_KEY', '命令行', '终端', '密钥']
  },

  // ── 存储与远程 ──
  {
    id: 'realtime-sse-storage',
    tab: 'realtime',
    titleKey: 'settings.tabs.realtime',
    title: '存储与远程',
    keywords: [
      'realtime',
      'sse',
      'redis',
      'storage',
      'outbox',
      'MAILAGENT_SSE_ENABLED',
      'REDIS_EVENTS_ENABLED',
      'REDIS_URL',
      '实时',
      '存储'
    ]
  },
  {
    id: 'realtime-remote-cloudflare',
    tab: 'realtime',
    anchorId: SETTINGS_ANCHORS.remote,
    titleKey: 'settings.remote.page.title',
    title: '远程访问与 Cloudflare Access',
    keywords: [
      'remote',
      'cloudflare',
      'cf',
      'access',
      'tunnel',
      'api',
      'MAILAGENT_REMOTE_ACCESS_ENABLED',
      'CF_AUDIENCE',
      'CF_TEAM_DOMAIN',
      'MAILAGENT_API_PORT',
      'local API service',
      '本机 API 服务',
      '远程',
      '访问',
      '隧道'
    ]
  },
  {
    id: 'realtime-keep-alive',
    tab: 'realtime',
    anchorId: SETTINGS_ANCHORS.keepAlive,
    titleKey: 'settings.keepAlive.title',
    title: '防休眠保活',
    keywords: [
      'KEEP_ALIVE_ENABLED',
      'KEEP_ALIVE_DIM',
      'keep awake',
      'keepalive',
      'prevent sleep',
      'dim',
      '防休眠',
      '睡眠',
      '调暗屏幕'
    ]
  },
  {
    id: 'realtime-log-level',
    tab: 'realtime',
    anchorId: SETTINGS_ANCHORS.logLevel,
    titleKey: 'settings.advanced.logLevel.label',
    title: '日志级别',
    keywords: ['LOG_LEVEL', 'log level', 'logging', 'debug', '日志', '调试']
  },
  {
    id: 'realtime-data-location',
    tab: 'realtime',
    anchorId: SETTINGS_ANCHORS.dataLocation,
    titleKey: 'settings.advanced.dbPath.label',
    title: '本地数据位置',
    keywords: ['data location', 'database', 'SQLite', 'db path', '数据位置', '数据库', '数据库位置']
  },

  // ── 实验室 ──
  {
    id: 'labs-flags',
    tab: 'labs',
    titleKey: 'settings.labs.page.title',
    title: '实验室特性开关',
    keywords: [
      'labs',
      'experimental',
      'flags',
      'MAILAGENT_SKILL_CATALOG_PROMPT',
      'MAILAGENT_MEMORY_LAYERS',
      'MAILAGENT_AG_UI_MIRROR',
      '实验',
      '开关'
    ]
  }
]

/** 搜不到时列出的常用入口：主题、通知、签名。 */
export const SETTINGS_SEARCH_SUGGESTIONS: readonly string[] = [
  'general-appearance',
  'notifications-desktop',
  'accounts-signature'
]

export function settingsEntryTitle(entry: SettingsSearchEntry, t: TFunction): string {
  return t(entry.titleKey, { defaultValue: entry.title })
}

/**
 * 按空白分词检索设置入口，显示名命中的排在只靠关键词命中的前面；空查询返回当前可见（含或不含
 * matters）全部索引项。
 * 传 `t` 时按当前界面语言的显示名也能搜到。
 */
export function searchSettingsItems(
  query: string,
  includeMatters: boolean,
  t?: TFunction
): SettingsSearchEntry[] {
  const pool = SETTINGS_SEARCH_ITEMS.filter((item) => includeMatters || item.tab !== 'matters')
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return pool
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  const matches = (...texts: string[]): boolean => {
    const haystack = texts.join(' ').toLowerCase()
    return tokens.every((tok) => haystack.includes(tok))
  }
  const byTitle: SettingsSearchEntry[] = []
  const byKeyword: SettingsSearchEntry[] = []
  for (const item of pool) {
    const shown = t ? settingsEntryTitle(item, t) : item.title
    if (matches(shown)) byTitle.push(item)
    else if (matches(shown, item.title, item.tab, ...item.keywords)) byKeyword.push(item)
  }
  return [...byTitle, ...byKeyword]
}
