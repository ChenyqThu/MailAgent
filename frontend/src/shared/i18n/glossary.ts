// 界面术语表：同一件事只用一个叫法。tests/shared/i18nGlossary.test.ts 拿它逐条检查两份 locale。
// 只收已经拍板的叫法和争议小的词；还在等负责人定的词不进来，定了再加。

export type GlossaryLocale = 'zh-CN' | 'en-US'

export interface BannedTerm {
  /** 检查编号，出现在测试的已知违例表里。 */
  id: string
  locale: GlossaryLocale
  pattern: RegExp
  /** 应该改成的叫法。 */
  use: string
  /** 允许出现这个词的键，写明理由。 */
  allowKeys?: readonly string[]
  /** 只检查键名匹配的文案。 */
  scope?: RegExp
}

export interface GlossaryEntry {
  concept: string
  zh: string
  en: string
  banned: readonly BannedTerm[]
}

export const GLOSSARY: readonly GlossaryEntry[] = [
  {
    concept: 'MailAgent 在本机运行的进程',
    zh: '后台服务',
    en: 'background service',
    banned: [
      {
        id: 'backend',
        locale: 'zh-CN',
        pattern: /后端/,
        use: '后台服务；指 AI 运行时用「AI 服务」'
      },
      {
        id: 'backend',
        locale: 'en-US',
        pattern: /\bbackend\b/i,
        use: 'background service / AI service'
      }
    ]
  },
  {
    concept: '本机数据库',
    zh: '数据库',
    en: 'database',
    banned: [
      { id: 'db', locale: 'zh-CN', pattern: /(?<![A-Za-z])DB(?![A-Za-z])/, use: '数据库' },
      { id: 'db', locale: 'en-US', pattern: /\bDB\b/, use: 'database' }
    ]
  },
  {
    concept: 'HTTP 请求头',
    zh: '请求头',
    en: 'header',
    banned: [{ id: 'header', locale: 'zh-CN', pattern: /[Hh]eader/, use: '请求头' }]
  },
  {
    concept: '重新执行一个失败的动作',
    zh: '重试',
    en: 'Retry',
    banned: [
      { id: 'tryAgain', locale: 'zh-CN', pattern: /再试一次/, use: '重试' },
      {
        id: 'retryInLoadHint',
        locale: 'zh-CN',
        pattern: /点「重试」/,
        use: '读数据失败时写「重新加载」',
        allowKeys: [
          // 重新生成回复方案，是重新执行动作
          'compose.planErrorHint',
          // 错误边界的按钮就叫「重试」，会重新渲染这个视图
          'calendar.errorBoundary.hint'
        ]
      }
    ]
  },
  {
    concept: '重新读取数据',
    zh: '重新加载',
    en: 'Reload',
    banned: [{ id: 'reloadOld', locale: 'zh-CN', pattern: /重新载入/, use: '重新加载' }]
  },
  {
    concept: '很短的时长',
    zh: '1 分钟内',
    en: 'under 1 min',
    banned: [
      { id: 'minutesShort', locale: 'zh-CN', pattern: /[<>]\d+m\b/, use: '「1 分钟内」这类说法' },
      { id: 'minutesShort', locale: 'en-US', pattern: /[<>]\d+m\b/, use: '“under 1 min”' }
    ]
  },
  {
    concept: '去掉两个对象之间的关联',
    zh: '解除关联',
    en: 'Unlink',
    banned: [{ id: 'unlinkOld', locale: 'zh-CN', pattern: /取消关联/, use: '解除关联' }]
  },
  {
    concept: '对话框里的「取消」',
    zh: '取消',
    en: 'Cancel',
    banned: [
      {
        id: 'cancelWait',
        locale: 'zh-CN',
        pattern: /取消等待/,
        use: '取消（只有真的在等待时才用 cancelWait 键）',
        allowKeys: ['settings.connectors.cancelWait']
      },
      {
        id: 'cancelWait',
        locale: 'en-US',
        pattern: /Stop waiting/i,
        use: 'Cancel',
        allowKeys: ['settings.connectors.cancelWait']
      }
    ]
  },
  {
    concept: '仓库里的文档路径',
    zh: '（不出现在界面上）',
    en: '(not shown in the UI)',
    banned: [
      {
        id: 'docsPath',
        locale: 'zh-CN',
        pattern: /(?:^|[^\w/])docs\/|\/[\w.-]+\.md\b/,
        use: '写出要做的步骤'
      },
      {
        id: 'docsPath',
        locale: 'en-US',
        pattern: /(?:^|[^\w/])docs\/|\/[\w.-]+\.md\b/,
        use: 'spell out the steps'
      }
    ]
  },
  {
    concept: '事项派发给哪种 Agent 执行',
    zh: '派发方式',
    en: 'dispatch method',
    banned: [{ id: 'dispatchProfile', locale: 'zh-CN', pattern: /执行档/, use: '派发方式' }]
  },
  {
    concept: '把邮件或日程写进 Notion（「同步」只指收邮件）',
    zh: '写入 Notion',
    en: 'write to Notion',
    banned: [
      { id: 'notionSync', locale: 'zh-CN', pattern: /同步到 ?Notion/, use: '写入 Notion' },
      {
        id: 'notionSyncFailed',
        locale: 'zh-CN',
        pattern: /同步失败/,
        use: '未写入 Notion',
        scope: /^(emailRow|emailList)\./
      },
      {
        id: 'notionSyncFailed',
        locale: 'en-US',
        pattern: /sync failed/i,
        use: 'Not written to Notion',
        scope: /^(emailRow|emailList)\./
      }
    ]
  },
  {
    concept: '通讯录 Agent 跑一轮，找出要整理的联系人',
    zh: '检查',
    en: 'check',
    banned: [
      {
        id: 'contactsScan',
        locale: 'zh-CN',
        pattern: /扫描/,
        use: '检查',
        scope: /^contacts\.agent\./
      },
      {
        id: 'contactsScan',
        locale: 'en-US',
        pattern: /\bscan/i,
        use: 'check',
        scope: /^contacts\.agent\./
      }
    ]
  }
]

export interface KeyLeafConvention {
  id: string
  locale: GlossaryLocale
  /** leafToValue：叶子键名匹配 leaf 的，值必须匹配 value。valueToLeaf：值匹配 value 的，叶子键名必须匹配 leaf。 */
  direction: 'leafToValue' | 'valueToLeaf'
  leaf: RegExp
  value: RegExp
  allowKeys?: readonly string[]
}

/** 键名约定：同一个叶子键名只表示一个意思，特殊的取消、重试要换一个键名（cancelDispatch、reject……）。 */
export const KEY_LEAF_CONVENTIONS: readonly KeyLeafConvention[] = [
  {
    id: 'cancelLeaf',
    locale: 'zh-CN',
    direction: 'leafToValue',
    leaf: /^cancel$/,
    value: /^取消$/
  },
  {
    id: 'cancelLeaf',
    locale: 'en-US',
    direction: 'leafToValue',
    leaf: /^cancel$/,
    value: /^Cancel$/
  },
  {
    id: 'retryLeaf',
    locale: 'zh-CN',
    direction: 'leafToValue',
    leaf: /^retr(y|ies)$/,
    value: /^重试/
  },
  {
    id: 'reloadLeaf',
    locale: 'zh-CN',
    direction: 'leafToValue',
    leaf: /^reload$/,
    value: /^重新加载/,
    // 内置浏览器刷新网页，与系统浏览器一致
    allowKeys: ['browserPane.reload']
  },
  {
    id: 'reloadValue',
    locale: 'zh-CN',
    direction: 'valueToLeaf',
    leaf: /reload/i,
    value: /^重新加载$/
  }
]

/** en-US 里允许出现汉字的键：语言自称，以及要求按中文邮箱名填写的说明。 */
export const ALLOW_CJK_IN_EN: readonly string[] = [
  'palette.lang.zh',
  'settings.general.language.zh',
  'search.subtitle',
  'settings.accounts.mail.inboxName.helper',
  'settings.accounts.mail.sentName.helper',
  'settings.sync.mailboxes.helper',
  'settings.sync.mailboxes.placeholder'
]

/** 整条不查的键：技术详情（允许写配置名），以及第三方服务的正式介绍。 */
export const GLOSSARY_EXEMPT_KEYS: readonly RegExp[] = [
  /Technical$/,
  /^settings\.connectors\.catalog\.desc\./
]
