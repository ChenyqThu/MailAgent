// 交互与文案约定规则共用的 AST 小工具。规则同时跑在 typescript-eslint（真实 lint）和 espree
// （RuleTester 的部分用例）两种 AST 上，所以这里只依赖 ESTree 节点加几种 TS 包装节点。

const WRAPPERS = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'ChainExpression'
])

/** 剥掉 `as X`、`!`、`satisfies X` 和可选链外壳。 */
function unwrap(node) {
  let cur = node
  while (cur && WRAPPERS.has(cur.type)) cur = cur.expression
  return cur
}

/** 成员访问的属性名：`a.b`、`a?.b`、`a['b']` 都返回 'b'，其余返回 null。 */
function propName(node) {
  const m = unwrap(node)
  if (!m || m.type !== 'MemberExpression') return null
  if (!m.computed && m.property.type === 'Identifier') return m.property.name
  if (m.computed && m.property.type === 'Literal' && typeof m.property.value === 'string') {
    return m.property.value
  }
  return null
}

/** 调用的名字：`f()` 返回 'f'，`a.f()` 返回 'f'。 */
function calleeName(call) {
  const callee = unwrap(call.callee)
  if (!callee) return null
  if (callee.type === 'Identifier') return callee.name
  return propName(callee)
}

/** `t(...)`、`i18n.t(...)`、`props.t(...)` 这类翻译调用。 */
function isTCall(node) {
  return node.type === 'CallExpression' && calleeName(node) === 't'
}

/** JSX 标签名：`<button>` → 'button'，`<Foo.Bar>` → 'Foo.Bar'。 */
function jsxName(opening) {
  const read = (n) => {
    if (n.type === 'JSXIdentifier') return n.name
    if (n.type === 'JSXMemberExpression') return `${read(n.object)}.${read(n.property)}`
    if (n.type === 'JSXNamespacedName') return `${n.namespace.name}:${n.name.name}`
    return ''
  }
  return read(opening.name)
}

function attrName(attr) {
  if (attr.type !== 'JSXAttribute') return null
  return attr.name.type === 'JSXNamespacedName'
    ? `${attr.name.namespace.name}:${attr.name.name.name}`
    : attr.name.name
}

function getAttr(opening, name) {
  return opening.attributes.find((a) => attrName(a) === name) ?? null
}

/** 属性值里的表达式：`x="a"` 返回 Literal，`x={expr}` 返回 expr，没有值或空表达式返回 null。 */
function attrValue(attr) {
  const v = attr?.value
  if (!v) return null
  if (v.type === 'JSXExpressionContainer') {
    return v.expression.type === 'JSXEmptyExpression' ? null : v.expression
  }
  return v
}

/** className 里能静态读到的全部类名（字面量、模板的静态片段、cn()/clsx() 的字符串实参）。 */
function staticClassTokens(opening) {
  const expr = attrValue(getAttr(opening, 'className'))
  if (!expr) return []
  const parts = []
  const collect = (n) => {
    if (!n) return
    if (n.type === 'Literal' && typeof n.value === 'string') parts.push(n.value)
    else if (n.type === 'TemplateLiteral') {
      for (const q of n.quasis) parts.push(q.value.cooked ?? '')
    } else if (n.type === 'CallExpression') n.arguments.forEach(collect)
    else if (n.type === 'ConditionalExpression') {
      collect(n.consequent)
      collect(n.alternate)
    } else if (n.type === 'LogicalExpression') collect(n.right)
  }
  collect(expr)
  return parts.join(' ').split(/\s+/).filter(Boolean)
}

/** 先序遍历子树；fn 返回 false 时不再进入这个节点的子节点。 */
function walk(sourceCode, root, fn) {
  const keys = sourceCode.visitorKeys
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return
    if (fn(node) === false) return
    for (const key of keys[node.type] ?? []) {
      const child = node[key]
      if (Array.isArray(child)) child.forEach(visit)
      else visit(child)
    }
  }
  visit(root)
}

function some(sourceCode, root, pred) {
  let found = false
  walk(sourceCode, root, (node) => {
    if (found) return false
    if (pred(node)) found = true
    return !found
  })
  return found
}

function isFunction(node) {
  return (
    !!node &&
    (node.type === 'ArrowFunctionExpression' ||
      node.type === 'FunctionExpression' ||
      node.type === 'FunctionDeclaration')
  )
}

/** 标识符在它所在作用域链上解析到的变量（找不到返回 null）。 */
function resolveVariable(sourceCode, identifier) {
  let scope = sourceCode.getScope(identifier)
  while (scope) {
    const variable = scope.set.get(identifier.name)
    if (variable) return variable
    scope = scope.upper
  }
  return null
}

/**
 * 标识符指向的同文件函数：function 声明、`const f = () => …`、`const f = useCallback(() => …, deps)`。
 * 来自 props、import 或别的写法时返回 null。
 */
function resolveFunction(sourceCode, identifier) {
  const def = resolveVariable(sourceCode, identifier)?.defs[0]
  if (!def) return null
  if (def.type === 'FunctionName') return def.node
  if (def.type !== 'Variable') return null
  const init = unwrap(def.node.init)
  if (isFunction(init)) return init
  if (init?.type === 'CallExpression' && calleeName(init) === 'useCallback') {
    const first = init.arguments[0]
    if (isFunction(first)) return first
  }
  return null
}

/** `const x = <init>` 的 init；不是 const 或没有初始值时返回 null。 */
function constInit(sourceCode, identifier) {
  const def = resolveVariable(sourceCode, identifier)?.defs[0]
  if (!def || def.type !== 'Variable') return null
  if (def.parent?.kind !== 'const' || def.node.id.type !== 'Identifier') return null
  return def.node.init ?? null
}

function fileMatches(file, patterns) {
  return patterns.some((p) => (typeof p === 'string' ? file.endsWith(p) : p.test(file)))
}

module.exports = {
  unwrap,
  propName,
  calleeName,
  isTCall,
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
  constInit,
  fileMatches
}
