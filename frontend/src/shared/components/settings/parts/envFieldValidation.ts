// 写入 .env 之前的格式检查。后台服务启动时才校验配置，填错会直接起不来。

import type { TFunction } from 'i18next'

export type EnvFieldFormat = 'url' | 'redisUrl' | 'port'

const ADDRESS_PREFIX: Record<Exclude<EnvFieldFormat, 'port'>, RegExp> = {
  url: /^https?:\/\//i,
  redisUrl: /^(rediss?|unix):\/\//i
}

function isAddress(value: string, prefix: RegExp): boolean {
  try {
    // 「https:example.com」也能被 URL 解析，所以前缀要另外查。
    return prefix.test(value) && new URL(value).href !== ''
  } catch {
    return false
  }
}

interface EnvValueRules {
  control: string
  format?: EnvFieldFormat
  min?: number
  max?: number
}

/** 不合法时返回给用户看的说明。空值表示「用默认值」，总是合法。 */
export function validateEnvValue(
  value: string,
  { control, format, min, max }: EnvValueRules,
  t: TFunction
): string | null {
  if (value === '') return null
  if (format === 'url' || format === 'redisUrl') {
    return isAddress(value, ADDRESS_PREFIX[format])
      ? null
      : t(`settings.envField.invalid.${format}`)
  }
  if (control !== 'number') return null
  const n = Number(value)
  // 后台按整数解析，「1e3」「10.5」它都不认。
  const [low, high] = format === 'port' ? [1, 65535] : [min ?? -Infinity, max ?? Infinity]
  const valid = /^-?\d+$/.test(value) && n >= low && n <= high
  return valid ? null : invalidNumberText({ control, format, min, max }, t)
}

/** 数字框里填了不是数字的内容时，浏览器给的 value 是空串，只能单独报。 */
export function invalidNumberText({ format, min, max }: EnvValueRules, t: TFunction): string {
  if (format === 'port') return t('settings.envField.invalid.port')
  return min !== undefined && max !== undefined
    ? t('settings.envField.invalid.range', { min, max })
    : t('settings.envField.invalid.integer')
}
