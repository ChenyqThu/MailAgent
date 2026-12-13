// 自写的全屏遮罩（fixed inset-0 加点击关闭）改用 <OverlayScrim dismiss onDismiss>。
// 原语统一了「有改动时点外面不关、卡片轻晃」和「从卡片里拖到遮罩上松开不算点外面」。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const {
  attrName,
  attrValue,
  staticClassTokens,
  isFunction,
  propName,
  fileMatches
} = require('../lib/ast.cjs')

const BASELINE_FILE = 'adhoc-scrim-baseline.json'
const POINTER_HANDLERS = new Set(['onClick', 'onMouseDown', 'onPointerDown'])
const EXEMPT_FILES = [/^src\/shared\/components\/ui\//, /^src\/shared\/components\/dev\//]

function looksLikeScrim(tokens) {
  if (tokens.includes('fixed') && tokens.includes('inset-0')) return true
  return tokens.some((token) => /-(backdrop|scrim)$/.test(token))
}

/** `(e) => e.stopPropagation()` 这类只拦冒泡的 handler 不算「点遮罩关闭」。 */
function onlyStopsPropagation(expr) {
  if (!isFunction(expr)) return false
  const isStop = (n) =>
    n?.type === 'CallExpression' &&
    ['stopPropagation', 'preventDefault'].includes(propName(n.callee))
  if (expr.body.type !== 'BlockStatement') return isStop(expr.body)
  return (
    expr.body.body.length > 0 &&
    expr.body.body.every((stmt) => stmt.type === 'ExpressionStatement' && isStop(stmt.expression))
  )
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Hand-rolled dismissable scrims must use the OverlayScrim primitive.' },
    messages: {
      adhocScrim:
        'Hand-rolled scrim with a pointer handler — use <OverlayScrim dismiss onDismiss> from @shared/components/ui/OverlayScrim.',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const baseline = createBaseline(context, BASELINE_FILE)

    return {
      'Program:exit': baseline.exit,
      JSXOpeningElement(node) {
        const dismisses = node.attributes.some(
          (attr) =>
            POINTER_HANDLERS.has(attrName(attr)) &&
            attrValue(attr) !== null &&
            !onlyStopsPropagation(attrValue(attr))
        )
        if (!dismisses) return
        if (looksLikeScrim(staticClassTokens(node))) {
          baseline.hit({ node, messageId: 'adhocScrim' })
        }
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
