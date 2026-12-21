// 查询语法里没被识别的部分，后端以编码返回，这里换成说明文字。

import type { TFunction } from 'i18next'

export function formatSearchWarning(code: string, t: TFunction): string {
  const [head, a = '', b = ''] = code.split(':')
  switch (head) {
    case 'empty_value':
      return t('palette.warn.emptyValue', { field: a })
    case 'unknown_value':
      return t('palette.warn.unknownValue', { field: a, value: b })
    case 'invalid_date':
    case 'invalid_relative_date':
      return t('palette.warn.invalidDate', { field: a, value: b })
    case 'unsupported_or':
      return a === 'negated' ? t('palette.warn.negatedOr') : t('palette.warn.crossClassOr')
    case 'unclosed_quote':
      return t('palette.warn.unclosedQuote')
    case 'dangling_or':
      return t('palette.warn.danglingOr')
    case 'empty_text':
      return t('palette.warn.emptyText')
    case 'parse_error':
      return t('palette.warn.parseError')
    default:
      return t('palette.warn.generic')
  }
}
