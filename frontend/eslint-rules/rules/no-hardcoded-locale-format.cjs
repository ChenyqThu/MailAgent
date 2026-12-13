// Ablation recurring-defect guard (7x occurrence): forbid hardcoding locale tags like
// `.toLocaleString('en-US')` in new UI code instead of respecting active i18n locale.

const { createBaseline, BASELINE_MESSAGES } = require('../lib/baseline.cjs')

const BASELINE_FILE = 'hardcoded-locale-baseline.json'
const LOCALE_TAG_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid hardcoded locale tags in .toLocaleString() calls'
    },
    messages: {
      hardcodedLocale:
        "Hardcoded locale '{{locale}}' in .toLocaleString() — use i18n.language or @shared/format helpers.",
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const baseline = createBaseline(context, BASELINE_FILE)

    return {
      'Program:exit': baseline.exit,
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
          baseline.hit({
            node: firstArg,
            messageId: 'hardcodedLocale',
            data: { locale: firstArg.value }
          })
        }
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
