// DESIGN.md §14 #2 + §16.6 — text-micro (11px mono) and text-meta (12px mono)
// are English-only by design. Enforces both:
//   Layer 1: Direct CJK literals/text in JSX children (zero tolerance).
//   Layer 2: {t('key')} whose zh-CN locale value contains CJK (ratchet baseline
//            for pre-existing files; zero tolerance on all new components/entries).

const fs = require('node:fs')
const path = require('node:path')

const MONO_CLASSES = ['text-micro', 'text-meta']
const CJK_RANGE = /[　-〿぀-ゟ゠-ヿ㐀-䶿一-鿿豈-﫿＀-￯]/

const FRONTEND_ROOT = path.resolve(__dirname, '../..')
const ZH_LOCALE_DIR = path.join(FRONTEND_ROOT, 'src/shared/i18n/locales/zh-CN')
const BASELINE_PATH = path.join(FRONTEND_ROOT, 'eslint-rules/cjk-mono-baseline.json')

let _cachedZhMap = null
let _cachedBaseline = null

function flattenLocale(obj, prefix, out) {
  if (!obj || typeof obj !== 'object') return
  for (const [k, v] of Object.entries(obj)) {
    const nextKey = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out.set(nextKey, v)
    } else if (v && typeof v === 'object') {
      flattenLocale(v, nextKey, out)
    }
  }
}

function getZhLocaleMap() {
  if (_cachedZhMap) return _cachedZhMap
  const map = new Map()
  if (fs.existsSync(ZH_LOCALE_DIR)) {
    for (const file of fs.readdirSync(ZH_LOCALE_DIR).sort()) {
      if (!file.endsWith('.json')) continue
      try {
        const data = JSON.parse(fs.readFileSync(path.join(ZH_LOCALE_DIR, file), 'utf8'))
        flattenLocale(data, '', map)
      } catch {
        // ignore unreadable locale in isolated test context
      }
    }
  }
  _cachedZhMap = map
  return map
}

function getBaseline() {
  if (_cachedBaseline !== null) return _cachedBaseline
  if (fs.existsSync(BASELINE_PATH)) {
    try {
      _cachedBaseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
      return _cachedBaseline
    } catch {
      _cachedBaseline = {}
      return _cachedBaseline
    }
  }
  _cachedBaseline = {}
  return _cachedBaseline
}

function getClassNameValue(node) {
  if (node.value?.type === 'Literal' && typeof node.value.value === 'string')
    return node.value.value
  if (node.value?.type === 'JSXExpressionContainer') {
    const expr = node.value.expression
    if (expr.type === 'TemplateLiteral') {
      return expr.quasis.map((q) => q.value?.cooked ?? '').join(' ')
    }
    if (expr.type === 'Literal' && typeof expr.value === 'string') return expr.value
    if (expr.type === 'CallExpression') {
      return expr.arguments
        .filter((a) => a.type === 'Literal' && typeof a.value === 'string')
        .map((a) => a.value)
        .join(' ')
    }
  }
  return ''
}

function hasMonoSize(classValue) {
  for (const cls of MONO_CLASSES) {
    const re = new RegExp(`(?:^|\\s)${cls}(?:$|\\s)`)
    if (re.test(classValue)) return cls
  }
  return null
}

function childContainsDirectCjk(child) {
  if (child.type === 'JSXText') return CJK_RANGE.test(child.value)
  if (child.type === 'Literal' && typeof child.value === 'string')
    return CJK_RANGE.test(child.value)
  if (child.type === 'JSXExpressionContainer') {
    const e = child.expression
    if (e.type === 'Literal' && typeof e.value === 'string') return CJK_RANGE.test(e.value)
    if (e.type === 'TemplateLiteral') {
      return e.quasis.some((q) => CJK_RANGE.test(q.value?.cooked ?? ''))
    }
  }
  return false
}

function extractTranslatedCjkKey(child, zhMap) {
  if (child.type !== 'JSXExpressionContainer') return null
  const e = child.expression
  if (
    e.type === 'CallExpression' &&
    e.callee.type === 'Identifier' &&
    e.callee.name === 't' &&
    e.arguments.length >= 1 &&
    e.arguments[0].type === 'Literal' &&
    typeof e.arguments[0].value === 'string'
  ) {
    const rawKey = e.arguments[0].value
    const normalized = rawKey.includes(':') ? rawKey.split(':').slice(1).join('.') : rawKey
    const val = zhMap.get(normalized) ?? zhMap.get(rawKey)
    if (typeof val === 'string' && CJK_RANGE.test(val)) {
      return normalized
    }
  }
  return null
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid CJK glyphs at text-micro/text-meta sizes (DESIGN.md §14 #2 / §16.6).'
    },
    messages: {
      cjk: 'CJK glyph rendered at `{{cls}}` (11–12px mono) — use text-aux (14px) for CN content.',
      cjkI18n:
        'i18n key `{{key}}` resolves to CJK in zh-CN while rendered at `{{cls}}` — use text-aux (14px).'
    },
    schema: []
  },
  create(context) {
    const zhMap = getZhLocaleMap()
    const baseline = getBaseline()
    const rawFilename = (context.filename ?? context.getFilename()).split('\\').join('/')
    const relPath = path.isAbsolute(rawFilename)
      ? path.relative(FRONTEND_ROOT, rawFilename).split('\\').join('/')
      : rawFilename
    const allowedLegacy = typeof baseline[relPath] === 'number' ? baseline[relPath] : 0
    let seenI18nHits = 0

    return {
      JSXOpeningElement(opening) {
        const classNameAttr = opening.attributes.find(
          (a) => a.type === 'JSXAttribute' && a.name?.name === 'className'
        )
        if (!classNameAttr) return
        const value = getClassNameValue(classNameAttr)
        const monoCls = hasMonoSize(value)
        if (!monoCls) return
        const parent = opening.parent
        if (!parent || !parent.children) return
        for (const child of parent.children) {
          if (childContainsDirectCjk(child)) {
            context.report({
              node: child,
              messageId: 'cjk',
              data: { cls: monoCls }
            })
            return
          }
          const cjkKey = extractTranslatedCjkKey(child, zhMap)
          if (cjkKey) {
            seenI18nHits += 1
            if (seenI18nHits > allowedLegacy) {
              context.report({
                node: child,
                messageId: 'cjkI18n',
                data: { cls: monoCls, key: cjkKey }
              })
            }
            return
          }
        }
      }
    }
  }
}

// 给 no-cjk-dynamic-t-in-mono-size 复用，不是规则配置的一部分。
module.exports._internals = { CJK_RANGE, getZhLocaleMap, getClassNameValue, hasMonoSize }
