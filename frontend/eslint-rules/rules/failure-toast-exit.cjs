// 失败提示只有一个出口 toastFailure（带「复制详情」，能重试的不自动消失）。
// 手里有错误对象却用 toastError，或者绕过它直接往 toast store 里 push 一条 error，都报。
// 只有静态文案、手里没有错误对象的 toastError（如「复制失败」）不报。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { calleeName, propName, some, fileMatches, unwrap } = require('../lib/ast.cjs')

const BASELINE_FILE = 'failure-toast-exit-baseline.json'
const EXEMPT_FILES = ['shared/state/toast.ts', 'shared/lib/toastFailure.ts']
const ERROR_HELPERS = new Set([
  'describeError',
  'describeToolError',
  'gatewayErrorText',
  'errorMessage',
  'readableIpcError',
  'hintOf'
])
// matterWriteErrorText、calendarErrorText、runErrorText……；裸的 errorText 是静态码的文案映射，不算。
const ERROR_TEXT_HELPER_RE = /\w+ErrorText$/

function carriesErrorObject(sourceCode, node) {
  return some(sourceCode, node, (n) => {
    if (n.type === 'CallExpression') {
      const name = calleeName(n)
      return !!name && (ERROR_HELPERS.has(name) || ERROR_TEXT_HELPER_RE.test(name))
    }
    return n.type === 'MemberExpression' && propName(n) === 'message'
  })
}

function isErrorVariantObject(node) {
  const obj = unwrap(node)
  return (
    obj?.type === 'ObjectExpression' &&
    obj.properties.some(
      (p) =>
        p.type === 'Property' &&
        !p.computed &&
        (p.key.name ?? p.key.value) === 'variant' &&
        p.value.type === 'Literal' &&
        p.value.value === 'error'
    )
  )
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Failure toasts go through toastFailure so they carry "copy details".'
    },
    messages: {
      toastErrorWithError:
        'toastError() is given an error here — use toastFailure({ title, error, t }) so the toast carries "copy details".',
      rawErrorPush:
        "Pushing a { variant: 'error' } toast directly — use toastFailure({ title, error, t }) (error: null for a summary without an error object).",
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const sourceCode = context.sourceCode
    const baseline = createBaseline(context, BASELINE_FILE)

    return {
      'Program:exit': baseline.exit,
      CallExpression(node) {
        const callee = unwrap(node.callee)
        if (callee.type === 'Identifier' && callee.name === 'toastError') {
          if (node.arguments.some((arg) => carriesErrorObject(sourceCode, arg))) {
            baseline.hit({ node, messageId: 'toastErrorWithError' })
          }
          return
        }
        if (propName(callee) === 'push' && isErrorVariantObject(node.arguments[0])) {
          baseline.hit({ node, messageId: 'rawErrorPush' })
        }
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
