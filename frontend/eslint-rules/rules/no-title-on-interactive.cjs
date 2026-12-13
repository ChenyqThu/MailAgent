// 可交互元素不挂原生 title，提示统一走 <HoverTip>。原生 title 出得慢、键盘聚焦时不出、
// 样式和键位显示都不受控。带键位的 title（shortcutInTitle）是另一档：键位必须走
// <HoverTip shortcut>，零容忍；其余存量按基线逐批迁。
// 非交互元素（截断文字的全文、日期、iframe）照常可以用 title。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const {
  jsxName,
  getAttr,
  attrValue,
  calleeName,
  unwrap,
  some,
  fileMatches
} = require('../lib/ast.cjs')

const TITLE_BASELINE = 'interactive-title-baseline.json'
const SHORTCUT_BASELINE = 'shortcut-in-title-baseline.json'

const INTERACTIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary'])
const INTERACTIVE_ROLE_RE =
  /^(button|menuitem\w*|tab|link|switch|checkbox|radio|option|combobox|treeitem|slider|spinbutton)$/
const POINTER_HANDLERS = ['onClick', 'onMouseDown', 'onPointerDown']
const SHORTCUT_CALLS = new Set(['shortcutHint', 'formatShortcut', 'shortcutDisplay', 'tip', 'hint'])
const GLYPH_RE = /[⌘⇧⌥⌃]/
const EXEMPT_FILES = [/^src\/shared\/components\/dev\//]

function literalValue(attr) {
  const value = unwrap(attrValue(attr))
  return value?.type === 'Literal' ? value.value : undefined
}

function isInteractive(opening, components) {
  const name = jsxName(opening)
  if (components.has(name)) return true
  // 自定义组件的 title 多半是它自己的 prop（卡片标题之类），不是 DOM title；
  // 真把 title 透传到 DOM 的组件，在它定义处的那一行会被下面的判断抓到。
  if (!/^[a-z]/.test(name)) return false
  const role = getAttr(opening, 'role')
  const roleValue = role ? literalValue(role) : undefined
  if (roleValue === 'separator') return false
  if (INTERACTIVE_TAGS.has(name)) return true
  if (typeof roleValue === 'string' && INTERACTIVE_ROLE_RE.test(roleValue)) return true
  if (POINTER_HANDLERS.some((handler) => getAttr(opening, handler))) return true
  const tabIndex = getAttr(opening, 'tabIndex')
  if (!tabIndex) return false
  const tabValue = unwrap(attrValue(tabIndex))
  const isMinusOne =
    (tabValue?.type === 'Literal' && Number(tabValue.value) === -1) ||
    (tabValue?.type === 'UnaryExpression' &&
      tabValue.operator === '-' &&
      tabValue.argument.type === 'Literal' &&
      tabValue.argument.value === 1)
  return !isMinusOne
}

function carriesShortcut(sourceCode, expr) {
  return some(sourceCode, expr, (n) => {
    if (n.type === 'CallExpression') {
      const callee = unwrap(n.callee)
      return callee.type === 'Identifier' && SHORTCUT_CALLS.has(calleeName(n))
    }
    if (n.type === 'Literal') return typeof n.value === 'string' && GLYPH_RE.test(n.value)
    if (n.type === 'TemplateElement') return GLYPH_RE.test(n.value.cooked ?? '')
    return false
  })
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Interactive elements use <HoverTip>, not the native title attribute.' },
    messages: {
      shortcutInTitle:
        'Shortcut shown through a native title — use <HoverTip shortcut="<id>"> (asChild when the wrapper would change layout).',
      titleOnInteractive:
        'Native title on an interactive element — use <HoverTip text=…> (asChild keeps layout; disabled buttons become aria-disabled so the tip still shows).',
      ...BASELINE_MESSAGES
    },
    schema: [
      {
        type: 'object',
        properties: { components: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false
      }
    ]
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const sourceCode = context.sourceCode
    const components = new Set(context.options[0]?.components ?? ['Button'])
    const titles = createBaseline(context, TITLE_BASELINE)
    const shortcuts = createBaseline(context, SHORTCUT_BASELINE)

    /** 截断全文的镜像写法：title 和子树里某个 {expr} 是同一个表达式。 */
    function mirrorsChild(opening, expr) {
      const text = sourceCode.getText(expr)
      return some(
        sourceCode,
        opening.parent,
        (n) =>
          n.type === 'JSXExpressionContainer' &&
          n.parent.type !== 'JSXAttribute' &&
          n.expression.type !== 'JSXEmptyExpression' &&
          sourceCode.getText(n.expression) === text
      )
    }

    return {
      'Program:exit'(node) {
        titles.exit(node)
        shortcuts.exit(node)
      },
      JSXOpeningElement(node) {
        const title = getAttr(node, 'title')
        if (!title || !isInteractive(node, components)) return
        const expr = attrValue(title)
        if (!expr) return
        if (expr.type === 'Identifier' && expr.name === 'undefined') return
        if (carriesShortcut(sourceCode, expr)) {
          shortcuts.hit({ node: title, messageId: 'shortcutInTitle' })
          return
        }
        if (expr.type !== 'Literal' && mirrorsChild(node, expr)) return
        titles.hit({ node: title, messageId: 'titleOnInteractive' })
      }
    }
  }
}

module.exports.baselineFiles = {
  [TITLE_BASELINE]: ['titleOnInteractive'],
  [SHORTCUT_BASELINE]: ['shortcutInTitle']
}
