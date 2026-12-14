// 失败时正文只说人话（发生了什么、下一步怎么办），后端原文、异常 message、
// last_error 只进「复制详情」/「技术详情」。来源和去处两端都命中才报：
//   来源：last_error 一类字段、X.error.message、catch 到的 e.message / String(e)、
//         errorMessage() / toolErrorDetail() 这类返回原文的 helper、X.errors.join()。
//   去处：JSX 正文、会显示出来的 JSX 属性、toast 的文字、t() 的插值、set*Error 一类 state。
// 值只沿 ?? || && 三元、模板、+、String()、.trim() 往下拆，不进别的函数调用的参数，
// 所以 describeError(err, t).message、runErrorText(x) 这些「已经翻成人话」的写法不报。
// `.message` 不按名字一律禁：保存在 state 里的 DescribedError.message 是正当用法。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const {
  unwrap,
  propName,
  calleeName,
  isTCall,
  jsxName,
  attrName,
  attrValue,
  isFunction,
  resolveVariable,
  fileMatches
} = require('../lib/ast.cjs')

const BASELINE_FILE = 'raw-error-text-baseline.json'

const RAW_FIELDS = new Set(['last_error', 'lastError', 'error_message', 'sync_error', 'last_oauth_error'])
const RAW_HELPERS = new Set(['toolErrorDetail', 'errText', 'errorMessage', 'readableIpcError'])
const TEXT_PASSTHROUGH = new Set(['trim', 'slice', 'toString', 'substring'])
const SINK_ATTRS = new Set([
  'title',
  'aria-label',
  'aria-description',
  'text',
  'hint',
  'label',
  'description',
  'detail',
  'placeholder',
  'subtitle',
  'content',
  'tooltip'
])
const WHOLE_ERROR_ATTRS = new Set(['title', 'aria-label'])
const DETAIL_SLOTS = new Set(['raw', 'details'])
const DETAIL_COMPONENTS = new Set(['TechnicalDetails', 'CopyDetailsButton'])
const TOAST_CALLS = new Set(['toastError', 'toastSuccess', 'toastInfo', 'toastWarning'])
const FAILURE_TOAST_RE = /^toast\w*Failure$/
const TEXT_SETTER_RE = /^set\w*(Err|Error|Message|Msg|Reason)\w*$/
const ERROR_SETTER_RE = /^set\w*(Err|Error)\w*$/
const EXEMPT_FILES = [
  'shared/lib/describeError.ts',
  'shared/lib/ipcErrors.ts',
  'shared/lib/toastFailure.ts',
  'shared/lib/redactSecrets.ts',
  'shared/components/agents/TechnicalDetails.tsx'
]

function keyName(property) {
  if (property.type !== 'Property' || property.computed) return null
  return property.key.type === 'Identifier' ? property.key.name : String(property.key.value)
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Raw error text only goes into "copy details", never into visible copy.' },
    messages: {
      rawErrorText:
        'Raw error text ({{source}}) reaches visible copy — show describeError(err, t).message (or a domain *ErrorText mapper) and put the original into CopyDetails / TechnicalDetails / toastFailure({ details }).',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const sourceCode = context.sourceCode
    const baseline = createBaseline(context, BASELINE_FILE)

    /** 标识符是不是「手里的错误对象」：catch 参数、.catch(fn) / .then(_, fn) 的参数、onError / onFail 回调的第一个参数。 */
    function isCaughtError(identifier) {
      const def = resolveVariable(sourceCode, identifier)?.defs[0]
      if (!def) return false
      if (def.type === 'CatchClause') return true
      if (def.type !== 'Parameter') return false
      const fn = def.node
      if (!isFunction(fn) || fn.params[0] !== def.name) return false
      const parent = fn.parent
      if (parent.type === 'CallExpression') {
        const method = propName(parent.callee)
        return (
          (method === 'catch' && parent.arguments[0] === fn) ||
          (method === 'then' && parent.arguments[1] === fn)
        )
      }
      return (
        parent.type === 'Property' &&
        parent.value === fn &&
        ['onError', 'onFail'].includes(keyName(parent))
      )
    }

    /** 叶子本身是不是原文来源；返回一个给报错信息用的简短说明，不是来源返回 null。 */
    function directSource(leaf) {
      if (leaf.type === 'Identifier') return RAW_FIELDS.has(leaf.name) ? leaf.name : null
      if (leaf.type === 'CallExpression') {
        const callee = unwrap(leaf.callee)
        if (callee.type === 'Identifier') {
          if (RAW_HELPERS.has(callee.name)) return `${callee.name}()`
          if (callee.name === 'String') {
            const arg = unwrap(leaf.arguments[0])
            if (arg?.type === 'Identifier' && isCaughtError(arg)) return `String(${arg.name})`
          }
          return null
        }
        if (propName(callee) === 'join' && propName(callee.object) === 'errors') {
          return 'errors.join()'
        }
        return null
      }
      if (leaf.type !== 'MemberExpression') return null
      const name = propName(leaf)
      if (name && RAW_FIELDS.has(name)) return name
      if (name !== 'message') return null
      const owner = unwrap(leaf.object)
      if (propName(owner) === 'error') return 'error.message'
      if (owner.type === 'Identifier' && isCaughtError(owner)) return `${owner.name}.message`
      return null
    }

    function leavesOf(expr, out = []) {
      const node = unwrap(expr)
      if (!node) return out
      switch (node.type) {
        case 'LogicalExpression':
          if (node.operator !== '&&') leavesOf(node.left, out)
          leavesOf(node.right, out)
          return out
        case 'ConditionalExpression':
          leavesOf(node.consequent, out)
          leavesOf(node.alternate, out)
          return out
        case 'TemplateLiteral':
          node.expressions.forEach((e) => leavesOf(e, out))
          return out
        case 'BinaryExpression':
          if (node.operator === '+') {
            leavesOf(node.left, out)
            leavesOf(node.right, out)
          }
          return out
        case 'CallExpression': {
          const callee = unwrap(node.callee)
          if (callee.type === 'Identifier' && callee.name === 'String') {
            out.push(node)
            node.arguments.forEach((arg) => leavesOf(arg, out))
            return out
          }
          if (callee.type === 'MemberExpression' && TEXT_PASSTHROUGH.has(propName(callee))) {
            return leavesOf(callee.object, out)
          }
          out.push(node)
          return out
        }
        default:
          out.push(node)
          return out
      }
    }

    /** 表达式里的原文来源（含同文件 const 的单跳别名）。 */
    function rawSource(expr, extra) {
      for (const leaf of leavesOf(expr)) {
        const direct = directSource(leaf) ?? extra?.(leaf) ?? null
        if (direct) return direct
        if (leaf.type !== 'Identifier') continue
        const def = resolveVariable(sourceCode, leaf)?.defs[0]
        if (def?.type !== 'Variable' || def.parent?.kind !== 'const') continue
        if (def.node.id.type !== 'Identifier' || !def.node.init) continue
        for (const inner of leavesOf(def.node.init)) {
          const aliased = directSource(inner) ?? extra?.(inner) ?? null
          if (aliased) return `${leaf.name} = ${aliased}`
        }
      }
      return null
    }

    /** title / aria-label 里把整个 error 对象或错误码当文字用。 */
    function wholeError(leaf) {
      if (leaf.type !== 'MemberExpression') return null
      const name = propName(leaf)
      if (name === 'error') return 'error'
      if (name === 'code' && propName(leaf.object) === 'error') return 'error.code'
      return null
    }

    /** set*Error(x.message)：x 不是 describe*() 的结果，也不是叫 described / desc 的变量。 */
    function undescribedMessage(leaf) {
      if (leaf.type !== 'MemberExpression' || propName(leaf) !== 'message') return null
      const owner = unwrap(leaf.object)
      if (owner.type === 'CallExpression' && /^describe/.test(calleeName(owner) ?? '')) return null
      if (owner.type === 'Identifier' && /^desc/i.test(owner.name)) return null
      if (propName(owner) && /^desc/i.test(propName(owner))) return null
      return `${sourceCode.getText(owner).slice(0, 24)}.message`
    }

    /** 已经在「复制详情」的位置里，或只是打日志。 */
    function inDetailSlot(node) {
      for (let cur = node.parent; cur; cur = cur.parent) {
        if (cur.type === 'JSXAttribute' && DETAIL_SLOTS.has(attrName(cur))) return true
        if (cur.type === 'Property' && DETAIL_SLOTS.has(keyName(cur))) return true
        if (cur.type === 'JSXElement' && DETAIL_COMPONENTS.has(jsxName(cur.openingElement))) {
          return true
        }
        if (cur.type === 'CallExpression') {
          const callee = unwrap(cur.callee)
          if (callee.type === 'MemberExpression' && unwrap(callee.object).name === 'console') {
            return true
          }
        }
      }
      return false
    }

    function check(expr, extra) {
      if (!expr) return
      const source = rawSource(expr, extra)
      if (!source || inDetailSlot(expr)) return
      baseline.hit({ node: expr, messageId: 'rawErrorText', data: { source } })
    }

    return {
      'Program:exit': baseline.exit,
      JSXExpressionContainer(node) {
        if (node.expression.type === 'JSXEmptyExpression') return
        if (node.parent.type === 'JSXElement' || node.parent.type === 'JSXFragment') {
          check(node.expression)
        }
      },
      JSXAttribute(node) {
        const name = attrName(node)
        if (!SINK_ATTRS.has(name)) return
        const expr = attrValue(node)
        if (!expr || expr.type === 'Literal') return
        check(expr, WHOLE_ERROR_ATTRS.has(name) ? wholeError : undefined)
      },
      CallExpression(node) {
        const callee = unwrap(node.callee)
        if (callee.type === 'Identifier') {
          const name = callee.name
          if (TOAST_CALLS.has(name)) {
            node.arguments.forEach((arg) => check(arg))
            return
          }
          if (TEXT_SETTER_RE.test(name)) {
            const extra = ERROR_SETTER_RE.test(name) ? undescribedMessage : undefined
            node.arguments.forEach((arg) => check(arg, extra))
            return
          }
        }
        const name = calleeName(node)
        if (name === 'push' || FAILURE_TOAST_RE.test(name ?? '')) {
          const options = unwrap(node.arguments[0])
          if (options?.type !== 'ObjectExpression') return
          for (const property of options.properties) {
            if (['title', 'detail'].includes(keyName(property))) check(property.value)
          }
          return
        }
        if ((isTCall(node) || name === 'tr') && node.arguments[1]) {
          const params = unwrap(node.arguments[1])
          if (params.type !== 'ObjectExpression') return
          for (const property of params.properties) {
            if (property.type === 'Property') check(property.value)
          }
        }
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
