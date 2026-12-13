// 点了会写数据的控件，要么界面立即变成新状态（乐观更新），要么这个控件立即进入
// 「进行中」并且不能再点。只在单个文件里判断：
//   noPendingBinding      —— handler 走到 X.mutate()，控件的 disabled / pending / value 等属性却没有
//                            引用 X.isPending 或任何 pending / busy / saving 类标识符。
//   actingButtonNoIndicator —— 按钮的 disabled 已经引用了自己触发的 X.isPending（它就是正在执行的
//                            那个按钮），但只变灰：没有转圈、没有 aria-busy、文字也不随之切换。
//                            改用 <Button pending={X.isPending}>。
// 乐观 mutation 不要求：同文件的 useOptimisticMutation / 带 onMutate 的 useMutation，
// 以及 eslint-rules/optimistic-hooks.json 名单里的 hook（名单由 vitest 校验与源码一致）。

const { createBaseline, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const {
  unwrap,
  propName,
  calleeName,
  jsxName,
  attrName,
  getAttr,
  attrValue,
  staticClassTokens,
  walk,
  some,
  isFunction,
  resolveVariable,
  resolveFunction,
  constInit
} = require('../lib/ast.cjs')
const OPTIMISTIC_HOOKS = new Set(Object.keys(require('../optimistic-hooks.json')))

const BASELINE_FILE = 'mutation-pending-baseline.json'
const TRIGGERS = new Set([
  'onClick',
  'onSelect',
  'onCheckedChange',
  'onValueChange',
  'onChange',
  'onToggle',
  'onPressedChange'
])
const STATE_ATTRS = [
  'disabled',
  'aria-busy',
  'aria-disabled',
  'pending',
  'busy',
  'loading',
  'value',
  'checked'
]
const BUSY_NAME_RE = /pending|busy|saving|loading|submitting/i
const MAX_CALL_DEPTH = 2

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Controls that trigger a mutation must show a pending state.' },
    messages: {
      noPendingBinding:
        'This control triggers {{mutation}}.mutate() but shows no pending state — bind {{mutation}}.isPending (e.g. <Button pending={…}>), or make the mutation optimistic.',
      actingButtonNoIndicator:
        'This button only greys out while {{mutation}} is pending — use <Button pending={ {{mutation}}.isPending }> so it shows a spinner and stays focusable.',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const sourceCode = context.sourceCode
    const baseline = createBaseline(context, BASELINE_FILE)

    function handlerOf(expr) {
      const node = unwrap(expr)
      if (isFunction(node)) return node
      if (node?.type === 'Identifier') return resolveFunction(sourceCode, node)
      return null
    }

    function closesHost(call) {
      const name = calleeName(call)
      if (!name) return false
      if (/^(onClose|close\w*)$/.test(name)) return true
      const arg = call.arguments[0]
      return /^set\w*Open$/.test(name) && arg?.type === 'Literal' && arg.value === false
    }

    /** handler（最多往下追两层同文件函数）里走到的 mutate 调用；先关掉宿主再提交的不算。 */
    function mutationsIn(fn, depth, seen, out) {
      if (seen.has(fn)) return out
      seen.add(fn)
      let closed = false
      walk(sourceCode, fn.body, (node) => {
        if (node.type !== 'CallExpression') return true
        if (closesHost(node)) {
          closed = true
          return true
        }
        const callee = unwrap(node.callee)
        const method = propName(callee)
        if (method === 'mutate' || method === 'mutateAsync') {
          if (!closed) out.push(unwrap(callee.object))
          return true
        }
        if (callee.type === 'Identifier' && depth < MAX_CALL_DEPTH && !closed) {
          const target = resolveFunction(sourceCode, callee)
          if (target) mutationsIn(target, depth + 1, seen, out)
        }
        return true
      })
      return out
    }

    function isOptimistic(owner) {
      if (owner.type !== 'Identifier') return false
      const def = resolveVariable(sourceCode, owner)?.defs[0]
      const init = def?.type === 'Variable' ? unwrap(def.node.init) : null
      if (init?.type !== 'CallExpression') return false
      const hook = calleeName(init)
      if (hook === 'useOptimisticMutation' || OPTIMISTIC_HOOKS.has(hook)) return true
      const options = unwrap(init.arguments[0])
      return (
        options?.type === 'ObjectExpression' &&
        options.properties.some((p) => p.type === 'Property' && p.key.name === 'onMutate')
      )
    }

    /** 表达式里出现的「进行中」标志：X.isPending 记为 X 的源码文本，其余 busy 类名字记为 '*'。 */
    function busyRefs(expr, follow = true, out = new Set()) {
      walk(sourceCode, expr, (node) => {
        if (node.type === 'MemberExpression') {
          const name = propName(node)
          if (name === 'isPending' || name === 'isLoading') {
            out.add(sourceCode.getText(unwrap(node.object)))
          } else if (name && BUSY_NAME_RE.test(name)) out.add('*')
          return true
        }
        if (node.type !== 'Identifier') return true
        if (BUSY_NAME_RE.test(node.name)) out.add('*')
        if (follow) {
          const init = constInit(sourceCode, node)
          if (init) busyRefs(init, false, out)
        }
        return true
      })
      return out
    }

    function showsProgress(element, mutationText) {
      const opening = element.openingElement
      if (getAttr(opening, 'aria-busy') || getAttr(opening, 'pending')) return true
      return element.children.some((child) =>
        some(sourceCode, child, (node) => {
          if (node.type === 'JSXOpeningElement') {
            return (
              /Loader|Spinner/.test(jsxName(node)) ||
              staticClassTokens(node).includes('animate-spin')
            )
          }
          if (node.type === 'MemberExpression') {
            return (
              propName(node) === 'isPending' &&
              sourceCode.getText(unwrap(node.object)) === mutationText
            )
          }
          return node.type === 'Identifier' && BUSY_NAME_RE.test(node.name)
        })
      )
    }

    return {
      'Program:exit': baseline.exit,
      JSXElement(element) {
        const opening = element.openingElement
        const triggers = opening.attributes.filter((attr) => TRIGGERS.has(attrName(attr)))
        if (triggers.length === 0) return

        const owners = new Map()
        let clickOwners = null
        for (const trigger of triggers) {
          const handler = handlerOf(attrValue(trigger))
          if (!handler) continue
          const found = mutationsIn(handler, 0, new Set(), []).filter((o) => !isOptimistic(o))
          for (const owner of found) owners.set(sourceCode.getText(owner), owner)
          if (attrName(trigger) === 'onClick') clickOwners = found.map((o) => sourceCode.getText(o))
        }
        if (owners.size === 0) return

        const bound = new Set()
        for (const name of STATE_ATTRS) {
          const expr = attrValue(getAttr(opening, name))
          if (expr) busyRefs(expr, true, bound)
        }
        const [first] = owners.keys()
        if (bound.size === 0) {
          baseline.hit({ node: opening, messageId: 'noPendingBinding', data: { mutation: first } })
          return
        }

        const disabled = attrValue(getAttr(opening, 'disabled'))
        if (!clickOwners || !disabled) return
        const disabledBy = busyRefs(disabled)
        const acting = clickOwners.find((text) => disabledBy.has(text))
        if (acting && !showsProgress(element, acting)) {
          baseline.hit({
            node: opening,
            messageId: 'actingButtonNoIndicator',
            data: { mutation: acting }
          })
        }
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
