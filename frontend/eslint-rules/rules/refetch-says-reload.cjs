// 「重新加载」用于重新读数据，「重试」用于重新执行一个动作。
// 按钮的 onClick 直接调 refetch，文字却写「重试」的，报错。
// onRetry 这类间接传入的回调不判（可能真是重新执行动作）。

const { getAttr, attrValue, isTCall, unwrap, some } = require('../lib/ast.cjs')
const { getZhLocaleMap } = require('./no-cjk-in-mono-size.cjs')._internals

const REFETCH_CALL_RE = /\.refetch\s*\(|(^|[^\w.$])refetch\w*\s*\(/

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'A button that refetches data says "重新加载" (reload), not "重试" (retry).'
    },
    messages: {
      refetchSaysRetry:
        "`{{key}}` reads 「重试」 but this button re-reads data — use t('common.reload'), or render QueryErrorState / QueryBoundary."
    },
    schema: []
  },
  create(context) {
    const sourceCode = context.sourceCode
    const zhMap = getZhLocaleMap()

    function refetches(expr) {
      const inner = unwrap(expr)
      if (inner.type === 'Identifier') return /^refetch/.test(inner.name)
      if (inner.type === 'MemberExpression') {
        return inner.property.type === 'Identifier' && inner.property.name === 'refetch'
      }
      return REFETCH_CALL_RE.test(sourceCode.getText(inner))
    }

    function retryKey(node) {
      if (!isTCall(node)) return null
      const first = node.arguments[0]
      if (first?.type !== 'Literal' || typeof first.value !== 'string') return null
      const key = first.value.includes(':')
        ? first.value.split(':').slice(1).join('.')
        : first.value
      return zhMap.get(key) === '重试' ? key : null
    }

    return {
      JSXElement(node) {
        const onClick = attrValue(getAttr(node.openingElement, 'onClick'))
        if (!onClick || !refetches(onClick)) return
        let key = null
        some(sourceCode, node, (n) => {
          key = n.type === 'CallExpression' ? retryKey(n) : null
          return key !== null
        })
        if (key !== null)
          context.report({
            node: node.openingElement,
            messageId: 'refetchSaysRetry',
            data: { key }
          })
      }
    }
  }
}
