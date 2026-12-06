// Ablation recurring-defect guard (7x occurrence): forbid hardcoding locale tags like
// `.toLocaleString('en-US')` in new UI code instead of respecting active i18n locale.

const fs = require('node:fs')
const path = require('node:path')

const FRONTEND_ROOT = path.resolve(__dirname, '../..')
const BASELINE_PATH = path.join(FRONTEND_ROOT, 'eslint-rules/hardcoded-locale-baseline.json')
const LOCALE_TAG_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/

let _cachedBaseline = null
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

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid hardcoded locale tags in .toLocaleString() calls'
    },
    messages: {
      hardcodedLocale:
        "Hardcoded locale '{{locale}}' in .toLocaleString() — use i18n.language or @shared/format helpers."
    },
    schema: []
  },
  create(context) {
    const baseline = getBaseline()
    const rawFilename = (context.filename ?? context.getFilename()).split('\\').join('/')
    const relPath = path.isAbsolute(rawFilename)
      ? path.relative(FRONTEND_ROOT, rawFilename).split('\\').join('/')
      : rawFilename
    const allowedLegacy = typeof baseline[relPath] === 'number' ? baseline[relPath] : 0
    let seen = 0

    return {
      CallExpression(node) {
        if (
          node.callee.type !== 'MemberExpression' ||
          node.callee.property.type !== 'Identifier' ||
          node.callee.property.name !== 'toLocaleString'
        ) {
          return
        }
        const firstArg = node.arguments[0]
        if (
          firstArg &&
          firstArg.type === 'Literal' &&
          typeof firstArg.value === 'string' &&
          LOCALE_TAG_RE.test(firstArg.value)
        ) {
          seen += 1
          if (seen > allowedLegacy) {
            context.report({
              node: firstArg,
              messageId: 'hardcodedLocale',
              data: { locale: firstArg.value }
            })
          }
        }
      }
    }
  }
}
