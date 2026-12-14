// 「重新加载」用于重新读数据，「重试」用于重新执行一个动作。
// 按钮的 onClick 重新读数据，文字却写「重试」的，报错。算作「重新读数据」的有三种：
//   1. 直接调 refetch（q.refetch、refetchDetail()……）；
//   2. 调以 reload 开头或名为 onReload 的函数（reloadFailed、组件 prop onReload……，名字说明它就是重新读数据）；
//   3. 同一个文件里，父组件把 refetch 经某个 prop（如 onRetry）传给子组件，子组件的按钮调这个 prop。
// 跨文件传进来的 onRetry 不判（可能真是重新执行动作）：这类组件把 prop 改名为 onReload 就归第 2 种。

const { getAttr, attrValue, attrName, isTCall, unwrap, some, walk, isFunction } = require('../lib/ast.cjs')
const { getZhLocaleMap } = require('./no-cjk-in-mono-size.cjs')._internals

const RELOAD_NAMES = new Set(['onReload', 'reload'])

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

    function escape(name) {
      return name.replace(/[$]/g, '\\$')
    }

    /** 表达式是不是在重新读数据。`names` 是额外算数的局部名（第 3 种里子组件收到的 prop）。 */
    function refetches(expr, names = new Set()) {
      const inner = unwrap(expr)
      const all = new Set([...RELOAD_NAMES, ...names])
      if (inner.type === 'Identifier') return /^(refetch|reload)/.test(inner.name) || all.has(inner.name)
      if (inner.type === 'MemberExpression') {
        return (
          inner.property.type === 'Identifier' &&
          (inner.property.name === 'refetch' ||
            /^reload/.test(inner.property.name) ||
            all.has(inner.property.name))
        )
      }
      const callNames = ['refetch\\w*', 'reload\\w*', ...[...all].map(escape)].join('|')
      const re = new RegExp(`\\.(?:refetch|reload\\w*|${[...all].map(escape).join('|')})\\s*\\(|(^|[^\\w.$])(?:${callNames})\\s*\\(`)
      return re.test(sourceCode.getText(inner))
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

    const reported = new Set()
    function checkButton(node, names) {
      if (reported.has(node)) return
      const onClick = attrValue(getAttr(node.openingElement, 'onClick'))
      if (!onClick || !refetches(onClick, names)) return
      let key = null
      some(sourceCode, node, (n) => {
        key = n.type === 'CallExpression' ? retryKey(n) : null
        return key !== null
      })
      if (key === null) return
      reported.add(node)
      context.report({ node: node.openingElement, messageId: 'refetchSaysRetry', data: { key } })
    }

    /** 文件里定义的组件函数（function X / const X = (…) => / memo(…) / forwardRef(…)）。 */
    function componentFunctions(program) {
      const map = new Map()
      walk(sourceCode, program, (n) => {
        if (n.type === 'FunctionDeclaration' && n.id) map.set(n.id.name, n)
        if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) {
          let init = n.init
          while (init.type === 'CallExpression' && init.arguments.length > 0) init = init.arguments[0]
          if (isFunction(init)) map.set(n.id.name, init)
        }
      })
      return map
    }

    /** 组件第一个参数里，名为 prop 的那一项绑定到的局部名。 */
    function propBinding(fn, prop) {
      const param = fn.params[0]
      if (!param) return null
      if (param.type === 'Identifier') return { member: prop }
      if (param.type !== 'ObjectPattern') return null
      for (const p of param.properties) {
        if (p.type !== 'Property' || p.computed) continue
        const key = p.key.type === 'Identifier' ? p.key.name : String(p.key.value)
        if (key !== prop) continue
        const value = p.value.type === 'AssignmentPattern' ? p.value.left : p.value
        return value.type === 'Identifier' ? { local: value.name } : null
      }
      return null
    }

    return {
      'Program:exit'(program) {
        const passed = new Map()
        walk(sourceCode, program, (n) => {
          if (n.type !== 'JSXElement') return
          checkButton(n)
          const name = n.openingElement.name
          if (name.type !== 'JSXIdentifier' || !/^[A-Z]/.test(name.name)) return
          for (const attr of n.openingElement.attributes) {
            const prop = attr.type === 'JSXAttribute' ? attrName(attr) : null
            if (!prop || prop === 'onClick') continue
            const value = attrValue(attr)
            if (value && refetches(value)) {
              const set = passed.get(name.name) ?? new Set()
              set.add(prop)
              passed.set(name.name, set)
            }
          }
        })
        if (passed.size === 0) return
        const components = componentFunctions(program)
        for (const [component, props] of passed) {
          const fn = components.get(component)
          if (!fn) continue
          const names = new Set()
          for (const prop of props) {
            const binding = propBinding(fn, prop)
            if (binding?.local) names.add(binding.local)
            if (binding?.member) names.add(binding.member)
          }
          if (names.size === 0) continue
          walk(sourceCode, fn.body, (n) => {
            if (n.type === 'JSXElement') checkButton(n, names)
          })
        }
      }
    }
  }
}
