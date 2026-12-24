// @ts-check
import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'
import sitemap from '@astrojs/sitemap'

// https://astro.build/config
export default defineConfig({
  // 正式域名，站点地图、canonical 和分享图的绝对地址都靠它
  site: 'https://mailagent.chenge.ink',
  output: 'static',
  devToolbar: { enabled: false },
  redirects: {
    // 应用菜单里的「使用指南」打开 /101/
    '/101': '/101/overview/',
    '/docs': '/101/overview/',
    '/en/101': '/en/101/overview/',
    '/en/docs': '/en/101/overview/',
    // iPhone 版的安装链接，安装码和桌面端的「去装 iPhone 版」都经过这里
    '/ios': 'https://testflight.apple.com/join/m95FMkVq',
    // 已经下线的功能
    '/101/group-chat': '/101/ai-chat/',
    '/en/101/group-chat': '/en/101/ai-chat/',
    '/101/ping-island': '/101/notifications/',
    '/en/101/ping-island': '/en/101/notifications/',
  },
  // bloub 的贴图按 import.meta.url 找，预打包会把路径弄错
  vite: { optimizeDeps: { exclude: ['@meowsora/bloub', '@meowsora/bloub-core', '@meowsora/bloub-plush'] } },
  integrations: [
    sitemap(),
    starlight({
      title: 'MailAgent',
      favicon: '/favicon.svg',
      // 框架自带的页面结构不动，只换掉和首页有关的几块；其余外观在 docs.css
      components: {
        Header: './src/components/docs/Header.astro',
        LanguageSelect: './src/components/docs/LanguageSelect.astro',
        PageFrame: './src/components/docs/PageFrame.astro',
        PageTitle: './src/components/docs/PageTitle.astro',
        SiteTitle: './src/components/docs/SiteTitle.astro',
        SocialIcons: './src/components/docs/SocialIcons.astro',
        ThemeProvider: './src/components/docs/ThemeProvider.astro',
        ThemeSelect: './src/components/docs/ThemeSelect.astro',
      },
      expressiveCode: {
        themes: ['starlight-light', 'starlight-dark'],
        useStarlightUiThemeColors: true,
        // data-color 由脚本写上；没有脚本时页面停在日间，代码块也要跟着是浅色
        themeCssSelector: ({ type }) => (type === 'dark' ? "[data-theme='dark'][data-color]" : "[data-theme='light']"),
        styleOverrides: { borderRadius: '14px', borderWidth: '0px', codeFontSize: '0.875rem', codePaddingBlock: '1rem', codePaddingInline: '1.25rem' },
      },
      defaultLocale: 'root',
      locales: {
        root: { label: '简体中文', lang: 'zh-CN' },
        en: { label: 'English', lang: 'en-US' },
      },
      customCss: ['./src/styles/docs.css'],
      // 分组名按 locales 里的 lang 翻译；页面名取各页的 title，没有英文的页面回落到中文
      sidebar: [
        {
          label: '开始使用',
          translations: { 'en-US': 'Getting Started' },
          items: [
            { slug: '101/overview' },
            { slug: '101/install-app' },
            { slug: '101/onboarding' },
            { slug: '101/davmail-setup' },
          ],
        },
        {
          label: '每天的工作',
          translations: { 'en-US': 'Everyday Work' },
          items: [
            { slug: '101/today' },
            { slug: '101/tasks' },
            { slug: '101/daily-inbox' },
            { slug: '101/compose-reply' },
            { slug: '101/teams' },
            { slug: '101/search' },
            { slug: '101/calendar' },
            { slug: '101/notifications' },
          ],
        },
        {
          label: '工作对象',
          translations: { 'en-US': 'Work Objects' },
          items: [
            { slug: '101/matters' },
            { slug: '101/contacts' },
            { slug: '101/library' },
          ],
        },
        {
          label: 'AI 与 Agent',
          translations: { 'en-US': 'AI & Agents' },
          items: [
            { slug: '101/ai-chat' },
            { slug: '101/models' },
            { slug: '101/autonomy' },
            { slug: '101/approvals' },
            { slug: '101/team-agents' },
            { slug: '101/skills' },
            { slug: '101/reports' },
          ],
        },
        {
          label: '连接与远程',
          translations: { 'en-US': 'Connect & Remote' },
          items: [
            { slug: '101/connectors' },
            { slug: '101/phone' },
            { slug: '101/feishu' },
            { slug: '101/remote-web' },
          ],
        },
        {
          label: '开发者：CLI 与自动化',
          translations: { 'en-US': 'Developers: CLI & Automation' },
          collapsed: true,
          items: [
            { slug: '101/install-backend' },
            { slug: '101/initial-sync' },
            { slug: 'agent/overview' },
            { slug: 'agent/setup' },
            { slug: 'agent/output-formats' },
            { slug: 'agent/exit-codes' },
            { slug: 'agent/auth' },
            { slug: 'agent/commands' },
            { slug: 'agent/long-tasks' },
            { slug: 'agent/json-schema' },
            { slug: 'agent/sse' },
            { slug: 'agent/webhook-redis' },
            { slug: 'agent/search-dsl' },
            { slug: 'agent/mcp-harness' },
            { slug: 'agent/mcp-setup' },
            { slug: 'agent/skill-delivery' },
            { slug: 'agent/ops' },
          ],
        },
        {
          label: '运维排障',
          translations: { 'en-US': 'Ops & Troubleshooting' },
          items: [
            { slug: '101/updates' },
            { slug: '101/troubleshooting' },
          ],
        },
      ],
    }),
  ],
})
