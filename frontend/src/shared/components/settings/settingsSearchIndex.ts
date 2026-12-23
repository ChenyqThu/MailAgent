// 设置搜索的索引和检索：每个子页一条，页内能直接跳到的设置项各一条。
//
// 纯数据加纯检索函数，不依赖 React 和路由；左列的搜索框和 ⌘K 共用。

import type { TFunction } from 'i18next'

import {
  ALL_SETTINGS_PAGES,
  SETTINGS_ANCHOR_PAGE,
  settingsPageIntroKey,
  settingsPageTitleKey,
  settingsTabLabelKey,
  splitSettingsPageId,
  type SettingsPageId
} from '@shared/lib/settingsPages'
import { AI_TAB_ANCHOR_IDS, SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import type { VisibleSettingsPages } from './useSettingsPages'

type AnchorId = keyof typeof SETTINGS_ANCHOR_PAGE

export interface SettingsSearchEntry {
  id: string
  kind: 'page' | 'item'
  page: SettingsPageId
  /** 设置项的落点；没有就停在页首。 */
  anchorId?: AnchorId
  titleKey: string
  /** 只参与匹配，不显示：中英两种说法、口语说法、环境变量名。 */
  keywords: readonly string[]
}

const PAGE_ENTRIES: Readonly<Record<SettingsPageId, { id?: string; keywords: readonly string[] }>> =
  {
    'general/appearance': {
      id: 'general-appearance',
      keywords: [
        'general',
        'appearance',
        'theme',
        'accent',
        'app icon',
        'language',
        'surface',
        'frosted',
        'solid',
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
        '外观、语言与主题',
        '颜色',
        'english',
        '换图标'
      ]
    },
    'general/body': {
      keywords: [
        'body',
        'body typography',
        'typography',
        'font',
        'font size',
        'line height',
        'line spacing',
        '正文',
        '字体',
        '字号',
        '字体大小',
        '行距',
        '行间距',
        '字太小',
        '看不清'
      ]
    },
    'general/tabs': {
      id: 'general-tab-workspace',
      keywords: ['Tab workspace', 'workspace', 'tabs', '标签', '工作区', '标签页', '新标签']
    },
    'general/about': {
      id: 'general-updates',
      keywords: [
        'update',
        'updater',
        'release',
        'about',
        'version',
        '更新',
        '关于',
        '版本',
        '应用更新',
        'diagnostics',
        '诊断',
        '升级',
        '日志'
      ]
    },
    'accounts/mail': {
      id: 'accounts-mail-source',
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
        '邮箱',
        '账户',
        '邮件源',
        '邮件账户与 DavMail',
        'MAILAGENT_BACKEND',
        'DAVMAIL_MANAGED',
        'MAIL_INBOX_NAME',
        'SYNC_MAILBOXES',
        '登录',
        'exchange',
        'outlook',
        '收不到邮件',
        '重新登录'
      ]
    },
    'accounts/folders': {
      keywords: [
        'folder',
        'folders',
        'SYNC_MAILBOXES',
        'FOLDER_SYNC_PAST_DAYS',
        'FOLDER_SYNC_MAX_MESSAGES',
        'DRAFTS_SYNC_ENABLED',
        'MAILAGENT_INBOUND_READ_RECONCILE_ENABLED',
        'DAVMAIL_FOLDER_SIZE_LIMIT',
        'DAVMAIL_ARCHIVE_SENT',
        'DAVMAIL_DRAFTS_FOLDER',
        'DAVMAIL_SENT_FOLDER',
        '草稿箱',
        '发件箱',
        '归档',
        '排序',
        '单文件夹上限'
      ]
    },
    'accounts/sync': {
      id: 'accounts-sync-window',
      keywords: [
        'sync',
        'calendar',
        'radar',
        'poll',
        'RADAR_POLL_INTERVAL',
        '同步',
        '日历',
        '轮询',
        '邮件与日历同步频率',
        'CALENDAR_CALDAV_SYNC_ENABLED',
        'caldav',
        '慢',
        '漏邮件',
        '间隔',
        'CalDAV 日历同步',
        '轮询间隔',
        '同步间隔'
      ]
    },
    'accounts/teams': {
      id: 'accounts-teams',
      keywords: [
        'teams',
        'microsoft teams',
        'msteams',
        'teams-mcp-server',
        'retention',
        'read horizon',
        'sync',
        '微软',
        '已读回执',
        '保留天数',
        '暂停同步',
        '聊天',
        '登录',
        '已读'
      ]
    },
    'accounts/notion': {
      id: 'accounts-notion',
      keywords: [
        'notion',
        'NOTION_TOKEN',
        'EMAIL_DATABASE_ID',
        'CALENDAR_DATABASE_ID',
        'database',
        'Notion 数据库同步',
        'SYNC_DATE_MODE',
        'SYNC_START_DATE',
        'SYNC_LOOKBACK_DAYS',
        'REVERSE_SYNC_INTERVAL',
        '回溯天数',
        '回写',
        '授权',
        '数据库',
        'token'
      ]
    },
    'accounts/signature': {
      id: 'accounts-signature',
      keywords: ['signature', 'sign-off', '签名', '落款']
    },
    'phone/phone': {
      keywords: [
        'phone',
        'iphone',
        'ios',
        'mobile app',
        'qr code',
        'scan',
        'pair',
        'relay',
        'prevent sleep',
        '扫码',
        '二维码',
        '配对',
        '出门',
        '休眠',
        '断开',
        '添加手机'
      ]
    },
    'ai/models': {
      keywords: [
        'ai',
        'model',
        'default model',
        '模型',
        '换模型',
        '翻译',
        '省钱',
        '费用',
        '缓存',
        '压缩',
        '摘要'
      ]
    },
    'ai/providers': {
      id: 'ai-providers',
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
        '本地模型',
        '中转'
      ]
    },
    'ai/privacy': {
      id: 'ai-privacy-mask',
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
        'Fail-Closed',
        '泄露',
        '安全'
      ]
    },
    'ai/rules': {
      keywords: [
        'approval',
        'standing rules',
        '老是问我',
        '别老问我',
        '免审批',
        '授权',
        '允许',
        '命令',
        '白名单',
        '撤回',
        '规则与放行',
        '放行规则',
        '放行记录',
        '放行窗口'
      ]
    },
    'ai/skills': {
      id: 'ai-skills',
      keywords: ['skills', 'skill trust', '技能', '信任', '插件', '安装']
    },
    'ai/memory': { keywords: ['memory', 'identity', '偏好', '人设', '忘记', 'soul', 'user'] },
    'ai/capabilities': {
      keywords: [
        'capabilities',
        'web search',
        'tavily',
        'TAVILY_API_KEY',
        '联网',
        '搜索',
        '日历工具'
      ]
    },
    'ai/feishu': {
      id: 'ai-im-feishu',
      keywords: [
        'Feishu IM',
        'feishu',
        'lark',
        '飞书',
        '飞书机器人',
        '绑定码',
        'App Secret',
        'MAILAGENT_IM_FEISHU',
        '手机',
        '机器人',
        '绑定'
      ]
    },
    'connectors/connectors': {
      id: 'connectors-workbench',
      keywords: [
        'Custom MCP Servers',
        'connectors',
        'stdio',
        'http',
        'mcp server',
        'plugin',
        '连接器',
        '外部工具',
        'MAILAGENT_MCP_CONNECTORS',
        'mcp',
        'notion',
        'linear',
        'github',
        '连接',
        '浏览器',
        '电脑操作'
      ]
    },
    'connectors/tools': {
      keywords: ['Built-in Connectors', 'built-in tools', 'tools', '工具', '免审批', '禁用']
    },
    'connectors/mcp': {
      id: 'connectors-mcp-service',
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
        '密钥',
        '对外 MCP 服务与 API Keys',
        'MAILAGENT_MCP_PUBLIC_URL',
        'claude',
        'cursor',
        '对外',
        'Streamable HTTP',
        'SSE'
      ]
    },
    'matters/autonomy': {
      id: 'matters-autonomy',
      keywords: [
        'autonomy',
        'careful',
        'proactive',
        '谨慎',
        '主动',
        '免审批',
        '单独设置',
        '自动',
        '放手',
        '先问我'
      ]
    },
    'matters/proactive': {
      keywords: [
        'proactive',
        'brief',
        'reminder',
        'budget',
        'quiet hours',
        '简报',
        '提醒',
        '预算',
        '免打扰',
        '工作日',
        '太吵'
      ]
    },
    'matters/routines': { keywords: ['routines', 'schedule', '定时', '自动', '例行'] },
    'matters/shared': {
      id: 'matters-config',
      keywords: [
        'Matters workspace settings',
        'matters',
        '事项',
        '事项工作台',
        'tags',
        'follow-up',
        'agent',
        '标签',
        '跟进'
      ]
    },
    'notifications/system': {
      id: 'notifications-desktop',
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
        '通知权限',
        '打扰'
      ]
    },
    'notifications/scenarios': {
      keywords: ['notifications', '通知', '太多通知', '分场景通知渠道']
    },
    'notifications/feishu': {
      id: 'notifications-feishu-alerts',
      keywords: [
        'ALERT_LEVELS',
        'feishu',
        'alert',
        'webhook',
        'FEISHU_NOTIFY_ENABLED',
        'FEISHU_APP_ID',
        'ALERT_ENABLED',
        'ALERT_FEISHU_WEBHOOK_URL',
        '飞书',
        '告警',
        'FEISHU_APP_SECRET',
        'FEISHU_CHAT_ID',
        'ALERT_FEISHU_WEBHOOK_SECRET',
        '启用飞书通知',
        '启用告警'
      ]
    },
    'integrations/kos': {
      id: 'integrations-kos',
      keywords: [
        'integrations',
        'kos',
        'MAILAGENT_KOS_CONSUMER_ENABLED',
        'KOS_MCP_BASE',
        '知识库',
        '集成',
        '知识大脑 (KOS) 与 OAuth',
        'KOS_OAUTH_CLIENT_ID',
        'KOS_OAUTH_CLIENT_SECRET',
        'MAILAGENT_KOS_INGEST_ENABLED',
        'KOS_INGEST_PRIORITY_FLOOR',
        'KOS_REQUIRE_LABELED',
        'MAILAGENT_BULK_CLIENT_ID',
        'MAILAGENT_BULK_CLIENT_SECRET',
        'MAILAGENT_KOS_L1_HOT_BLOCK_ENABLED',
        'MAILAGENT_KOS_TIME_DECAY_ENABLED',
        'gbrain',
        '入库',
        '找专家',
        '启用 KOS 工具',
        '推送邮件入库',
        '仅推送已标注的邮件',
        '入库重要度门槛',
        '连接检查'
      ]
    },
    'integrations/attachments': { keywords: ['ocr', '图片', '扫描件', 'cli', '命令行'] },
    'realtime/library': {
      keywords: ['library', 'semantic search', '资料库', '文件夹', '挂载', '语义']
    },
    'realtime/live': {
      id: 'realtime-sse-storage',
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
        '存储',
        'BODY_DUAL_WRITE_ENABLED',
        'MAILAGENT_OUTBOX_POLL_INTERVAL_SEC',
        'MAILAGENT_OUTBOX_MAX_ATTEMPTS',
        'MAILAGENT_OUTBOX_CONCURRENCY',
        '刷新',
        '日志',
        '启用实时更新'
      ]
    },
    'realtime/remote': {
      id: 'realtime-remote-cloudflare',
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
        '隧道',
        '远程访问与 Cloudflare Access',
        'MAILAGENT_API_ALLOWED_EMAIL',
        '手机',
        '外网',
        '浏览器',
        '启用本机 API 服务'
      ]
    },
    'labs/labs': {
      id: 'labs-flags',
      keywords: [
        'labs',
        'experimental',
        'flags',
        'MAILAGENT_SKILL_CATALOG_PROMPT',
        'MAILAGENT_MEMORY_LAYERS',
        'MAILAGENT_AG_UI_MIRROR',
        '实验',
        '开关',
        '实验室特性开关',
        'beta',
        '实验功能'
      ]
    }
  }

const ITEM_ENTRIES: ReadonlyArray<
  Omit<SettingsSearchEntry, 'kind' | 'page'> & { anchorId: AnchorId }
> = [
  {
    id: 'general-auto-download',
    anchorId: SETTINGS_ANCHORS.autoDownload,
    titleKey: 'settings.update.autoDownload',
    keywords: ['auto download', 'update', '自动更新', '自动下载更新']
  },
  {
    id: 'accounts-folder-sync',
    anchorId: SETTINGS_ANCHORS.folderSync,
    titleKey: 'settings.folder.section.title',
    keywords: [
      'folder',
      'folders',
      'custom folder',
      'SYNC_FOLDERS',
      '文件夹',
      '自定义文件夹',
      '自定义文件夹同步'
    ]
  },
  {
    id: 'accounts-history-sync',
    anchorId: SETTINGS_ANCHORS.historySync,
    titleKey: 'settings.sync.history.title',
    keywords: ['history', 'past mail', 'backfill', 'old mail', '历史邮件', '旧邮件', '补同步']
  },
  {
    id: 'ai-usage-dashboard',
    anchorId: AI_TAB_ANCHOR_IDS.usage,
    titleKey: 'settings.usageDashboard.title',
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
      '探测日志',
      'AI 用量与缓存命中率监控',
      'AI 用量与缓存监控'
    ]
  },
  {
    id: 'ai-gateway',
    anchorId: AI_TAB_ANCHOR_IDS.gateway,
    titleKey: 'settings.ai.title',
    keywords: [
      'gateway',
      'LLM_API_BASE',
      'LLM_API_KEY',
      '网关',
      'default model',
      'fallback model',
      '默认模型',
      '备用模型',
      'AI 网关与默认模型',
      '网关 base URL',
      '启用模型列表'
    ]
  },
  {
    id: 'ai-translate',
    anchorId: AI_TAB_ANCHOR_IDS.translate,
    titleKey: 'settings.ai.translate.title',
    keywords: ['translate', 'LLM_TRANSLATE_MODEL', 'LLM_TRANSLATE_BASE_URL', '翻译', '翻译模型']
  },
  {
    id: 'ai-image-gen',
    anchorId: AI_TAB_ANCHOR_IDS.imageGenModel,
    titleKey: 'settings.imageGenModel.title',
    keywords: [
      'Image generation model',
      'provider',
      'image',
      'generation',
      '生图',
      '图片',
      '生图模型'
    ]
  },
  {
    id: 'ai-cache-title-compact',
    anchorId: AI_TAB_ANCHOR_IDS.cache,
    titleKey: 'settings.search.items.aiCacheTitleCompact',
    keywords: [
      'Auto Compact',
      'cache',
      'prompt cache',
      'auto title',
      'compact',
      'token',
      '缓存',
      '标题',
      '压缩',
      '提示词缓存、自动标题与上下文压缩',
      '启用提示词缓存'
    ]
  },
  {
    id: 'ai-teams-digest',
    anchorId: AI_TAB_ANCHOR_IDS.teamsDigest,
    titleKey: 'settings.ai.teamsDigest.title',
    keywords: [
      'teams',
      'digest',
      'unread',
      'summary',
      'haiku',
      'claude-haiku-5-5',
      '未读',
      '对话摘要',
      '未读对话摘要',
      'Teams 未读对话摘要'
    ]
  },
  {
    id: 'ai-approval',
    anchorId: AI_TAB_ANCHOR_IDS.approval,
    titleKey: 'settings.ai.approval.title',
    keywords: ['agent', 'approval', '审批', '自动执行', '审批方式']
  },
  {
    id: 'ai-exec-policy',
    anchorId: AI_TAB_ANCHOR_IDS.execPolicy,
    titleKey: 'settings.execPolicy.title',
    keywords: ['Exec Policy', 'exec', 'allowlist', '执行策略', '白名单', '总是允许', '自动化策略']
  },
  {
    id: 'ai-skill-packs',
    anchorId: AI_TAB_ANCHOR_IDS.skillPacks,
    titleKey: 'settings.skillPacks.title',
    keywords: ['skill pack', 'install skill', 'github', 'npm', '技能包', '安装技能', '技能包安装']
  },
  {
    id: 'ai-memory',
    anchorId: AI_TAB_ANCHOR_IDS.memory,
    titleKey: 'settings.memory.title',
    keywords: ['memory', '记忆']
  },
  {
    id: 'ai-standing-docs',
    anchorId: AI_TAB_ANCHOR_IDS.standingDocs,
    titleKey: 'settings.standingDocs.title',
    keywords: [
      'Standing Docs',
      'standing',
      'user.md',
      'soul',
      'rules',
      'memory.md',
      '身份',
      '文档',
      '身份与记忆文档'
    ]
  },
  {
    id: 'notifications-mail',
    anchorId: SETTINGS_ANCHORS.mailNotify,
    titleKey: 'settings.notifications.channels.mailTitle',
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
    anchorId: SETTINGS_ANCHORS.meetingNotify,
    titleKey: 'settings.notifications.channels.meetingTitle',
    keywords: [
      'meeting reminder',
      'meeting prep',
      'calendar alert',
      '会议提醒',
      '会前准备',
      '日程提醒'
    ]
  },
  {
    id: 'integrations-attachment-ocr',
    anchorId: SETTINGS_ANCHORS.attachmentOcr,
    titleKey: 'settings.integrations.attachments.title',
    keywords: [
      'OCR',
      'attachment',
      'text recognition',
      'scanned PDF',
      'MAILAGENT_ATTACHMENT_OCR_ENABLED',
      '附件',
      '文字识别',
      '扫描件',
      '附件处理'
    ]
  },
  {
    id: 'integrations-cli-key',
    anchorId: SETTINGS_ANCHORS.cliKey,
    titleKey: 'settings.integrations.cli.title',
    keywords: [
      'CLI',
      'command line',
      'api key',
      'MAILAGENT_CLI_API_KEY',
      '命令行',
      '终端',
      '密钥',
      '命令行访问密钥'
    ]
  },
  {
    id: 'realtime-keep-alive',
    anchorId: SETTINGS_ANCHORS.keepAlive,
    titleKey: 'settings.keepAlive.title',
    keywords: [
      'KEEP_ALIVE_ENABLED',
      'KEEP_ALIVE_DIM',
      'keep awake',
      'keepalive',
      'prevent sleep',
      'dim',
      '防休眠',
      '睡眠',
      '调暗屏幕',
      '防休眠保活'
    ]
  },
  {
    id: 'phone-relay',
    anchorId: SETTINGS_ANCHORS.phoneRelay,
    titleKey: 'settings.phone.relay.label',
    keywords: ['relay', 'relay server', 'iroh', '中继', '自己架设', '连不上手机']
  },
  {
    id: 'realtime-log-level',
    anchorId: SETTINGS_ANCHORS.logLevel,
    titleKey: 'settings.advanced.logLevel.label',
    keywords: ['LOG_LEVEL', 'log level', 'logging', 'debug', '日志', '调试', '日志级别']
  },
  {
    id: 'realtime-data-location',
    anchorId: SETTINGS_ANCHORS.dataLocation,
    titleKey: 'settings.advanced.dbPath.label',
    keywords: [
      'data location',
      'database',
      'SQLite',
      'db path',
      '数据位置',
      '数据库',
      '数据库位置',
      '本地数据位置'
    ]
  }
]

/** 全部条目：先是各子页（按左列的顺序），再是设置项。 */
export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchEntry[] = [
  ...ALL_SETTINGS_PAGES.map((page) => ({
    id: page,
    kind: 'page' as const,
    page,
    titleKey: settingsPageTitleKey(page),
    ...PAGE_ENTRIES[page]
  })),
  ...ITEM_ENTRIES.map((item) => ({
    ...item,
    kind: 'item' as const,
    page: SETTINGS_ANCHOR_PAGE[item.anchorId]
  }))
]

/** 搜不到时列出的常用入口。 */
export const SETTINGS_SEARCH_SUGGESTIONS: readonly string[] = [
  'general-appearance',
  'notifications-desktop',
  'accounts-signature'
]

/** 结果的第二行：设置项写「大类 · 子页」；页面的名字已经在第一行，只写大类。 */
export function settingsEntryPlace(entry: SettingsSearchEntry, t: TFunction): string {
  const tab = t(settingsTabLabelKey(splitSettingsPageId(entry.page).tab))
  return entry.kind === 'page' ? tab : `${tab} · ${t(settingsPageTitleKey(entry.page))}`
}

/** 名字命中 0，某个关键词里有整句 1，几个词分散在关键词、说明和所在位置里 2，没命中 null。 */
function matchRank(entry: SettingsSearchEntry, query: string, t: TFunction): number | null {
  const words = query.split(/\s+/)
  const hasAll = (text: string): boolean => words.every((word) => text.includes(word))
  const title = t(entry.titleKey).toLowerCase()
  if (hasAll(title)) return 0
  const keywords = entry.keywords.map((keyword) => keyword.toLowerCase())
  if (keywords.some((keyword) => keyword.includes(query))) return 1
  const intro = entry.kind === 'page' ? t(settingsPageIntroKey(entry.page)) : ''
  const place = `${settingsEntryPlace(entry, t)} ${entry.page}`
  return hasAll([title, ...keywords, intro, place].join(' ').toLowerCase()) ? 2 : null
}

/** 按空白分词检索现在能打开的页面和设置项；同样命中时页面在前。空查询返回全部。 */
export function searchSettingsItems(
  query: string,
  visible: VisibleSettingsPages,
  t: TFunction
): SettingsSearchEntry[] {
  const pool = SETTINGS_SEARCH_ITEMS.filter(
    (entry) =>
      visible.has(entry.page) &&
      (entry.anchorId !== SETTINGS_ANCHORS.keepAlive || visible.has(entry.anchorId))
  )
  const needle = query.trim().toLowerCase()
  if (!needle) return pool
  return pool
    .map((entry) => ({ entry, rank: matchRank(entry, needle, t) }))
    .filter((hit): hit is { entry: SettingsSearchEntry; rank: number } => hit.rank !== null)
    .sort((a, b) => a.rank - b.rank)
    .map((hit) => hit.entry)
}
