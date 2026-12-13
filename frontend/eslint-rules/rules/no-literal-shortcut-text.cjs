// 界面上显示的键位只取自 keymap（<HoverTip shortcut>、Popmenu 的 shortcutId、
// Kbd / KbdHint 的 shortcut）。写死的 ⌘⌥⇧⌃ 文字、formatShortcut('<字面量>')、
// <Kbd keys="…"> 在换平台、换 web 版或键位改动后会和实际按键对不上。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { calleeName, jsxName, attrName, attrValue, fileMatches } = require('../lib/ast.cjs')

const BASELINE_FILE = 'literal-shortcut-baseline.json'
const GLYPH_RE = /[⌘⌥⇧⌃]/
const KEY_COMPONENTS = new Set(['Kbd', 'KbdHint', 'RowHint', 'PaletteRowHint'])
const EXEMPT_FILES = [
  /^src\/shared\/keymap\.ts$/,
  /^src\/shared\/lib\/formatShortcut\.ts$/,
  /^src\/shared\/hooks\/useShortcut\.ts$/,
  /^src\/shared\/components\/dev\//,
  // 发给模型的提示词，不是界面文字。
  /^src\/ai-gateway\//
]

function isStringish(node) {
  return (
    !!node &&
    ((node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral')
  )
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Shortcut text shown in the UI must come from the keymap.' },
    messages: {
      literalGlyph:
        'Hard-coded shortcut glyph — take the display from the keymap (<HoverTip shortcut>, Popmenu shortcutId, <Kbd shortcut>).',
      formatLiteral:
        'formatShortcut() with a literal — register the binding in keymap.ts and show it by id.',
      keysLiteral:
        '<{{name}} keys="…"> hard-codes the key — pass shortcut={id} so it follows the keymap.',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const baseline = createBaseline(context, BASELINE_FILE)

    // formatShortcut('⇧←') 和 keys="⌘⌫" 各报一次，里面的字面量不再按 literalGlyph 重复报。
    const claimed = new WeakSet()

    return {
      'Program:exit': baseline.exit,
      CallExpression(node) {
        const first = node.arguments[0]
        if (calleeName(node) === 'formatShortcut' && isStringish(first)) {
          claimed.add(first)
          baseline.hit({ node, messageId: 'formatLiteral' })
        }
      },
      JSXAttribute(node) {
        if (attrName(node) !== 'keys') return
        const name = jsxName(node.parent)
        const value = attrValue(node)
        if (!KEY_COMPONENTS.has(name) || !isStringish(value)) return
        claimed.add(value)
        baseline.hit({ node, messageId: 'keysLiteral', data: { name } })
      },
      Literal(node) {
        if (typeof node.value !== 'string' || !GLYPH_RE.test(node.value)) return
        if (!claimed.has(node)) baseline.hit({ node, messageId: 'literalGlyph' })
      },
      TemplateLiteral(node) {
        if (!node.quasis.some((q) => GLYPH_RE.test(q.value.cooked ?? ''))) return
        if (!claimed.has(node)) baseline.hit({ node, messageId: 'literalGlyph' })
      },
      JSXText(node) {
        if (GLYPH_RE.test(node.value)) baseline.hit({ node, messageId: 'literalGlyph' })
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
