/** 语言和路径的对应：中文在 `/`，英文在 `/en/`。首页的长文案在 src/content/landing/，这里只有框架上的短词。 */
export type Locale = 'zh-CN' | 'en'

export function getLocale(url: URL): Locale {
  return url.pathname.split('/')[1] === 'en' ? 'en' : 'zh-CN'
}

/**
 *   localizePath('en', '/docs/')   → '/en/docs/'
 *   localizePath('zh-CN', '/en/')  → '/'
 */
export function localizePath(locale: Locale, path: string): string {
  const base = path.replace(/^\/en(?=\/|$)/, '') || '/'
  return locale === 'en' ? `/en${base}` : base
}

const UI = {
  'zh-CN': {
    skipToContent: '跳到主内容',
    home: '首页',
    download: '下载',
    language: 'English',
    night: '夜间模式',
    privacy: '隐私',
    terms: '条款',
  },
  en: {
    skipToContent: 'Skip to content',
    home: 'Home',
    download: 'Download',
    language: '中文',
    night: 'Dark mode',
    privacy: 'Privacy',
    terms: 'Terms',
  },
}

export const t = (locale: Locale) => UI[locale]
