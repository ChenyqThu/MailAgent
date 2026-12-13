// no-cjk-in-mono-size 只认得出 t('字面量')。键是拼出来的（t(`scope.${x}`)）或在两个
// 字面量之间二选一时，它看不到中文落进 11–12px 等宽字号。这里补上这两种：
//   - 模板键：按开头的固定部分找 zh-CN 里同前缀的键，有一个是中文就提示；
//   - cond ? t('a') : t('b')：两个键分别查。
// 存量已清零，按 error 启用、不设基线；修法同样是 useCjkMonoSwap。

const { CJK_RANGE, getZhLocaleMap, getClassNameValue, hasMonoSize } =
  require('./no-cjk-in-mono-size.cjs')._internals

function isTCall(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 't' &&
    node.arguments.length >= 1
  )
}

function literalKeyIsCjk(node, zhMap) {
  if (!isTCall(node)) return null
  const arg = node.arguments[0]
  if (arg.type !== 'Literal' || typeof arg.value !== 'string') return null
  const val = zhMap.get(arg.value)
  return typeof val === 'string' && CJK_RANGE.test(val) ? arg.value : null
}

function templateKeyIsCjk(node, zhMap) {
  if (!isTCall(node)) return null
  const arg = node.arguments[0]
  if (arg.type !== 'TemplateLiteral' || arg.expressions.length === 0) return null
  const prefix = arg.quasis[0]?.value?.cooked ?? ''
  if (prefix === '') return null
  for (const [key, val] of zhMap) {
    if (key.startsWith(prefix) && CJK_RANGE.test(val)) return `${prefix}*`
  }
  return null
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Hint when a dynamic t() key that resolves to CJK renders at text-micro/text-meta.'
    },
    messages: {
      cjkDynamic:
        'i18n key `{{key}}` can resolve to CJK in zh-CN while rendered at `{{cls}}` — swap the class with useCjkMonoSwap.'
    },
    schema: []
  },
  create(context) {
    const zhMap = getZhLocaleMap()
    return {
      JSXOpeningElement(opening) {
        const classNameAttr = opening.attributes.find(
          (a) => a.type === 'JSXAttribute' && a.name?.name === 'className'
        )
        if (!classNameAttr) return
        const monoCls = hasMonoSize(getClassNameValue(classNameAttr))
        if (!monoCls) return
        for (const child of opening.parent?.children ?? []) {
          if (child.type !== 'JSXExpressionContainer') continue
          const e = child.expression
          const key =
            templateKeyIsCjk(e, zhMap) ??
            (e.type === 'ConditionalExpression'
              ? (literalKeyIsCjk(e.consequent, zhMap) ?? literalKeyIsCjk(e.alternate, zhMap))
              : null)
          if (key) {
            context.report({ node: child, messageId: 'cjkDynamic', data: { cls: monoCls, key } })
            return
          }
        }
      }
    }
  }
}
