// 按键只走 keymap。组件里手写 `e.key === 'x'` 匹配快捷键，? 帮助里查不到，
// 换平台、改键位时也不会跟着变。改用 matchesKeymap(evt, id) / useKeymapShortcut / useKeymapAction，
// 没有条目就先在 keymap.ts 里登记。
// 报两类：(A) 动作键——单个可打印字符、F1–F12（F10 除外）、Backspace、Delete；
//         (B) 任意键配修饰键（所在 && / || 链里有不带 ! 的 metaKey / ctrlKey / altKey / shiftKey）。
// 不带修饰键的 Enter / Escape / 方向键 / Tab / 空格 是激活、关闭、导航，不算快捷键。
// 输入框自己的编辑键（handler 挂在 input / textarea / *Input / *Field / *Editor 的 onKeyDown 上）不管。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const {
  unwrap,
  propName,
  jsxName,
  attrName,
  attrValue,
  walk,
  some,
  isFunction,
  constInit,
  fileMatches
} = require('../lib/ast.cjs')

const BASELINE_FILE = 'raw-shortcut-key-baseline.json'
const EVENT_NAME_RE = /^(e|ev|evt|event|keyEvent)$/
const ACTION_KEY_RE = /^(F[1-9]|F1[12]|Backspace|Delete)$/
const MODIFIERS = new Set(['metaKey', 'ctrlKey', 'altKey', 'shiftKey'])
const INPUT_COMPONENT_RE = /(Input|Textarea|TextArea|Field|Editor)$/
const INPUT_EVENT_TYPE_RE = /KeyboardEvent<\s*HTML(Input|TextArea)Element\b/
const EXEMPT_FILES = [
  /^src\/shared\/hooks\/useShortcut\.ts$/,
  // 菜单自己的字母定位和 ⌫ 返回上级。
  /^src\/shared\/components\/ui\/Popmenu\.tsx$/,
  /(^|\/)useMenuKeyboard\.tsx?$/,
  /^src\/shared\/components\/dev\//
]

function isEventKey(node) {
  let member = unwrap(node)
  // e.key.toLowerCase() === 'k'
  if (
    member?.type === 'CallExpression' &&
    ['toLowerCase', 'toUpperCase'].includes(propName(member.callee))
  ) {
    member = unwrap(unwrap(member.callee).object)
  }
  if (member?.type !== 'MemberExpression' || propName(member) !== 'key') return false
  const owner = unwrap(member.object)
  if (owner.type === 'Identifier') return EVENT_NAME_RE.test(owner.name)
  return propName(owner) === 'nativeEvent'
}

function stringValue(node) {
  const n = unwrap(node)
  return n?.type === 'Literal' && typeof n.value === 'string' ? n.value : null
}

function isActionKey(key) {
  return (key.length === 1 && key !== ' ') || ACTION_KEY_RE.test(key)
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Shortcuts are matched through the keymap, not hand-written key checks.' },
    messages: {
      rawShortcutKey:
        "Hand-written shortcut match on '{{key}}' — use matchesKeymap(evt, id) / useKeymapShortcut and register the binding in keymap.ts.",
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const sourceCode = context.sourceCode
    const baseline = createBaseline(context, BASELINE_FILE)

    const candidates = []
    // 输入类元素的键盘 handler：直接写在属性上的函数，以及属性里引用到的同文件变量名。
    const inputHandlers = new Set()
    const inputHandlerNames = new Set()

    function chainRoot(node) {
      let cur = node
      while (
        cur.parent &&
        (cur.parent.type === 'LogicalExpression' ||
          (cur.parent.type === 'UnaryExpression' && cur.parent.operator === '!'))
      ) {
        cur = cur.parent
      }
      return cur
    }

    function hasPositiveModifier(root, follow = true) {
      return some(sourceCode, root, (node) => {
        if (node.type === 'MemberExpression' && MODIFIERS.has(propName(node))) {
          const parent = node.parent.type === 'ChainExpression' ? node.parent.parent : node.parent
          return !(parent.type === 'UnaryExpression' && parent.operator === '!')
        }
        if (follow && node.type === 'Identifier') {
          const negated = node.parent.type === 'UnaryExpression' && node.parent.operator === '!'
          const init = negated ? null : constInit(sourceCode, node)
          return !!init && hasPositiveModifier(init, false)
        }
        return false
      })
    }

    function consider(node, keys, chain) {
      const withModifier = chain ? hasPositiveModifier(chain) : false
      const shifted =
        chain &&
        some(sourceCode, chain, (n) => n.type === 'MemberExpression' && propName(n) === 'shiftKey')
      const hit = keys.find((key) => {
        if (key === 'ContextMenu' || (key === 'F10' && shifted)) return false
        return isActionKey(key) || withModifier
      })
      if (hit !== undefined) candidates.push({ node, key: hit })
    }

    function enclosingFunctions(node) {
      const out = []
      for (let cur = node.parent; cur; cur = cur.parent) if (isFunction(cur)) out.push(cur)
      return out
    }

    function isInputHandler(fn) {
      if (inputHandlers.has(fn)) return true
      const param = fn.params[0]
      if (
        param?.typeAnnotation &&
        INPUT_EVENT_TYPE_RE.test(sourceCode.getText(param.typeAnnotation))
      ) {
        return true
      }
      if (fn.type === 'FunctionDeclaration') return !!fn.id && inputHandlerNames.has(fn.id.name)
      let holder = fn.parent
      // const onKey = useCallback((e) => …, deps)
      if (holder.type === 'CallExpression' && holder.arguments[0] === fn) holder = holder.parent
      return (
        holder.type === 'VariableDeclarator' &&
        holder.id.type === 'Identifier' &&
        inputHandlerNames.has(holder.id.name)
      )
    }

    return {
      JSXAttribute(node) {
        if (attrName(node) !== 'onKeyDown') return
        const name = jsxName(node.parent)
        if (name !== 'input' && name !== 'textarea' && !INPUT_COMPONENT_RE.test(name)) return
        const expr = attrValue(node)
        if (!expr) return
        if (isFunction(expr)) inputHandlers.add(expr)
        walk(sourceCode, expr, (n) => {
          const isProperty =
            n.parent.type === 'MemberExpression' && n.parent.property === n && !n.parent.computed
          if (n.type === 'Identifier' && !isProperty) inputHandlerNames.add(n.name)
          return true
        })
      },
      BinaryExpression(node) {
        if (!['===', '!==', '==', '!='].includes(node.operator)) return
        const key = isEventKey(node.left)
          ? stringValue(node.right)
          : isEventKey(node.right)
            ? stringValue(node.left)
            : null
        if (key !== null) consider(node, [key], chainRoot(node))
      },
      SwitchStatement(node) {
        if (!isEventKey(node.discriminant)) return
        for (const switchCase of node.cases) {
          const key = switchCase.test ? stringValue(switchCase.test) : null
          if (key !== null) consider(switchCase.test, [key], null)
        }
      },
      CallExpression(node) {
        const callee = unwrap(node.callee)
        if (propName(callee) !== 'includes' || !isEventKey(node.arguments[0])) return
        const list = unwrap(callee.object)
        if (list.type !== 'ArrayExpression') return
        const keys = list.elements
          .map((el) => (el ? stringValue(el) : null))
          .filter((k) => k !== null)
        consider(node, keys, chainRoot(node))
      },
      'Program:exit'(program) {
        for (const { node, key } of candidates) {
          if (enclosingFunctions(node).some(isInputHandler)) continue
          baseline.hit({ node, messageId: 'rawShortcutKey', data: { key } })
        }
        baseline.exit(program)
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
