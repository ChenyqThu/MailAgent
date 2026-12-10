// DESIGN.md §16. i18next + react-i18next + browser-languagedetector + ICU.
// V1 ships zh-CN (default) + en-US. localStorage 'mailagent.language' overrides
// the detector; absent → falls back to navigator.language → zh-CN.

import i18n from 'i18next'
import ICU from 'i18next-icu'
import LanguageDetector from 'i18next-browser-languagedetector'
import { initReactI18next } from 'react-i18next'

import zhCommon from './locales/zh-CN'
import enCommon from './locales/en-US'

export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const
export type Locale = (typeof SUPPORTED_LOCALES)[number]

void i18n
  .use(ICU)
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      'zh-CN': { common: zhCommon },
      'en-US': { common: enCommon }
    },
    fallbackLng: 'zh-CN',
    supportedLngs: SUPPORTED_LOCALES as unknown as string[],
    defaultNS: 'common',
    ns: ['common'],
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'mailagent.language',
      caches: ['localStorage']
    },
    interpolation: {
      escapeValue: false
    }
  })

/** 在两种界面语言之间切换，选择写进 localStorage。 */
export function toggleLocale(): void {
  const current = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN'
  void i18n.changeLanguage(current === 'zh-CN' ? 'en-US' : 'zh-CN')
}

export default i18n
