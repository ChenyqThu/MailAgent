// 等待重启的改动在横幅里显示成设置项的名称，不显示 env 键名。
//
// 重启 store 只存键名，名称到显示时才按当前语言取：存下来的文字不会跟着切换语言。新增一个要重启
// 才生效的设置项时在这里补一行，漏了会被 tests/shared/envKeyLabels.test.ts 拦下。
// 单看名字分不清是哪一组的设置项（「过去多少天」「App ID」），用它所在那一节的标题。

import type { TFunction } from 'i18next'

const MAIL_SOURCE = 'settings.accounts.source.title'
const NOTION = 'settings.accounts.notion.title'
const CALENDAR = 'settings.sync.calendar.title'
const FEISHU = 'settings.notifications.feishu.title'
const ALERT = 'settings.notifications.alert.title'
const KOS = 'settings.integrations.kos.title'
const STATS = 'settings.integrations.stats.title'
const PROJECT_PROGRESS = 'settings.restart.names.projectProgress'

export const ENV_KEY_LABELS: Readonly<Record<string, string>> = {
  ALERT_ENABLED: ALERT,
  ALERT_FEISHU_WEBHOOK_SECRET: ALERT,
  ALERT_FEISHU_WEBHOOK_URL: ALERT,
  ALERT_LEVELS: ALERT,
  BODY_DUAL_WRITE_ENABLED: 'settings.realtime.body.title',
  CALENDAR_CALDAV_SYNC_ENABLED: CALENDAR,
  CALENDAR_CALDAV_SYNC_POLL_INTERVAL_SEC: CALENDAR,
  CALENDAR_CALDAV_SYNC_WINDOW_FUTURE_DAYS: CALENDAR,
  CALENDAR_CALDAV_SYNC_WINDOW_PAST_DAYS: CALENDAR,
  CALENDAR_DATABASE_ID: 'settings.accounts.notion.calendarDatabaseId.label',
  CALENDAR_DATA_SOURCE_ID: NOTION,
  CALENDAR_FUTURE_DAYS: CALENDAR,
  CALENDAR_PAST_DAYS: CALENDAR,
  CALENDAR_REMINDER_LEAD_MINUTES: 'settings.accounts.calendar.reminderLead.label',
  CALENDAR_SYNC_MODE: CALENDAR,
  CF_AUDIENCE: 'settings.remote.audience.label',
  CF_TEAM_DOMAIN: 'settings.remote.url.teamLabel',
  DASHBOARD_PASSWORD: 'settings.integrations.dashboard.password.label',
  DAVMAIL_ARCHIVE_SENT: 'settings.accounts.davmail.archiveSent.label',
  DAVMAIL_CALDAV_PORT: 'settings.accounts.davmail.caldavPort.label',
  DAVMAIL_DRAFTS_FOLDER: 'settings.accounts.davmail.draftsFolder.label',
  DAVMAIL_FOLDER_SIZE_LIMIT: 'settings.accounts.davmail.folderSizeLimit.label',
  DAVMAIL_HOST: 'settings.accounts.davmail.host.label',
  DAVMAIL_IMAP_PORT: 'settings.accounts.davmail.imapPort.label',
  DAVMAIL_MANAGED: MAIL_SOURCE,
  DAVMAIL_POC_CIPHER_KEY: 'settings.accounts.davmail.cipherKey.label',
  DAVMAIL_POC_MODE: 'settings.accounts.davmail.pocMode.label',
  DAVMAIL_SENT_FOLDER: 'settings.accounts.davmail.sentFolder.label',
  DAVMAIL_SMTP_PORT: 'settings.accounts.davmail.smtpPort.label',
  DRAFTS_SYNC_ENABLED: 'settings.accounts.davmail.draftsSync.label',
  EMAIL_DATABASE_ID: 'settings.accounts.notion.databaseId.label',
  EMAIL_DATA_SOURCE_ID: NOTION,
  FEISHU_APP_ID: FEISHU,
  FEISHU_APP_SECRET: FEISHU,
  FEISHU_CHAT_ID: FEISHU,
  FEISHU_NOTIFY_ENABLED: FEISHU,
  FOLDER_SYNC_MAX_MESSAGES: 'settings.folder.window.maxMessages.label',
  FOLDER_SYNC_PAST_DAYS: 'settings.folder.window.pastDays.label',
  KEEP_ALIVE_DIM: 'settings.keepAlive.dim.label',
  KEEP_ALIVE_ENABLED: 'settings.keepAlive.enabled.label',
  KOS_INGEST_PRIORITY_FLOOR: KOS,
  KOS_MCP_BASE: KOS,
  KOS_OAUTH_CLIENT_ID: KOS,
  KOS_OAUTH_CLIENT_SECRET: KOS,
  KOS_REQUIRE_LABELED: KOS,
  LLM_AGENT_ENABLED: 'settings.restart.names.preprocess',
  LLM_API_BASE: 'settings.ai.apiBase.label',
  LLM_API_KEY: 'settings.ai.apiKey.label',
  LLM_CACHE_ENABLED: 'settings.ai.cache.title',
  LLM_CACHE_TTL: 'settings.ai.cache.title',
  LLM_CONTEXT_PAGE_ID: 'agents.preprocess.contextPageId',
  LLM_ENABLED_MODELS: 'settings.ai.enabledModels.label',
  LLM_FALLBACK_MODELS: 'settings.ai.fallbacks.label',
  LLM_MODEL: 'settings.ai.model.label',
  LLM_TRANSLATE_API_KEY: 'settings.ai.translateApiKey.label',
  LLM_TRANSLATE_BASE_URL: 'settings.ai.translateBaseUrl.label',
  LLM_TRANSLATE_MODEL: 'settings.ai.translateModel.label',
  LOG_LEVEL: 'settings.advanced.logLevel.label',
  MAILAGENT_API_ALLOWED_EMAIL: 'settings.remote.allowedEmail.label',
  MAILAGENT_ATTACHMENT_OCR_ENABLED: 'settings.integrations.ocr.label',
  MAILAGENT_BACKEND: MAIL_SOURCE,
  MAILAGENT_BULK_CLIENT_ID: KOS,
  MAILAGENT_BULK_CLIENT_SECRET: KOS,
  MAILAGENT_CLI_API_KEY: 'settings.integrations.cli.title',
  MAILAGENT_IM_WEB_ENABLED: 'settings.imFeishu.web.title',
  MAILAGENT_INBOUND_READ_RECONCILE_ENABLED: 'settings.accounts.davmail.readReconcile.label',
  MAILAGENT_KOS_CONSUMER_ENABLED: KOS,
  MAILAGENT_KOS_INGEST_ENABLED: KOS,
  MAILAGENT_KOS_L1_HOT_BLOCK_ENABLED: KOS,
  MAILAGENT_KOS_TIME_DECAY_ENABLED: KOS,
  MAILAGENT_MEM0_CAPTURE: 'settings.aiMemory.capture.label',
  MAILAGENT_MEMORY_LAYERS: 'settings.labs.memoryLayers.label',
  MAILAGENT_OPENNESS_WEB_TOOLS: 'settings.systemCapabilities.web.title',
  MAILAGENT_OUTBOX_CONCURRENCY: 'settings.advanced.outbox.concurrency.label',
  MAILAGENT_OUTBOX_MAX_ATTEMPTS: 'settings.advanced.outbox.attempts.label',
  MAILAGENT_OUTBOX_POLL_INTERVAL_SEC: 'settings.advanced.outbox.poll.label',
  MAILAGENT_REMOTE_ACCESS_ENABLED: 'settings.remote.status.label',
  MAILAGENT_REPORT_AGENT_ENABLED: 'agents.reportsMaster.label',
  MAILAGENT_SSE_ENABLED: 'settings.realtime.sse.title',
  MAIL_ACCOUNT_NAME: 'settings.accounts.mail.accountName.label',
  MAIL_INBOX_NAME: 'settings.accounts.mail.inboxName.label',
  MAIL_SENT_NAME: 'settings.accounts.mail.sentName.label',
  MEMORY_CAPTURE_MODEL: 'settings.memoryCaptureModel.title',
  NOTION_TOKEN: NOTION,
  NOTION_WORKSPACE_ID: NOTION,
  NOTION_WORKSPACE_NAME: NOTION,
  PROJECT_PROGRESS_DATABASE_ID: PROJECT_PROGRESS,
  PROJECT_PROGRESS_FILTER_BU: PROJECT_PROGRESS,
  PROJECT_PROGRESS_SYNC_ENABLED: PROJECT_PROGRESS,
  RADAR_POLL_INTERVAL: 'settings.sync.radarInterval.label',
  REDIS_EVENTS_ENABLED: 'settings.realtime.redis.title',
  REDIS_URL: 'settings.realtime.redis.title',
  REVERSE_SYNC_INTERVAL: 'settings.sync.reverseInterval.label',
  STATS_REPORT_INTERVAL: 'settings.advanced.stats.interval.label',
  STATS_REPORT_TOKEN: STATS,
  STATS_REPORT_URL: STATS,
  SYNC_DATE_MODE: 'settings.sync.window.title',
  SYNC_FOLDERS: 'settings.folder.section.title',
  SYNC_LOOKBACK_DAYS: 'settings.sync.lookbackDays.label',
  SYNC_MAILBOXES: 'settings.sync.mailboxes.label',
  SYNC_START_DATE: 'settings.sync.startDate.label',
  USER_EMAIL: 'settings.accounts.mail.userEmail.label',
  'im:feishu': 'settings.imFeishu.title'
}

/** 同一个名称只出现一次；没有登记的键合成一项「其他设置」，排在最后。 */
export function restartLabels(keys: readonly string[], t: TFunction): string[] {
  const known = keys.filter((key) => Object.hasOwn(ENV_KEY_LABELS, key))
  const labels = known.map((key) => t(ENV_KEY_LABELS[key]))
  if (known.length < keys.length) labels.push(t('settings.restart.names.other'))
  return Array.from(new Set(labels))
}
