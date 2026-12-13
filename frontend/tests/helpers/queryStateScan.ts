// 读取态检查的扫描器（tests/shared/queryStateGate.test.ts 用）。带类型信息找出「查询结果」
// 变量（类型上有 data、isError，还有 isPending 或 isLoading，且不是 mutation），再看声明
// 所在的函数怎么用它：
//   A  读了 data，从不看失败，并且把 data 的回退值（`q.data ?? []`、`?? 0`、`?? 'x'`）渲染
//      了出来：读取失败时界面上就是空列表、0 或默认值；
//   C  看了失败，却没把「还在读」单独区分出来；
//   D  回退值（`q.data ?? []`）的 length 当成数量显示，路径上没有任何状态判断。
//
// 豁免写在源码里（都要带理由）：
//   · useQuery 选项 `meta: { optional: '理由' }`：增强型的读取，读不到就不显示；
//   · 声明上一行 `// query-optional: 理由`（自定义 hook 没有 meta 可写时用）；
//   · 声明上一行 `// query-pending-ok: 理由`（只豁免 C：data 一定有值，如 initialData）；
//   · 显示数量的那一行上方 `query-count-ok: 理由`（只豁免 D）。

import ts from 'typescript'

export type QueryStateCheck = 'A' | 'C' | 'D'

export interface QueryStateFinding {
  check: QueryStateCheck
  file: string
  line: number
  name: string
}

const FAILURE = new Set([
  'isError',
  'error',
  'isRefetchError',
  'isFetchNextPageError',
  'isLoadingError',
  'failureCount',
  'failureReason',
  'errorUpdatedAt',
  'errorUpdateCount',
  'status'
])

const PENDING = new Set([
  'isPending',
  'isLoading',
  'isInitialLoading',
  'isSuccess',
  'status',
  'fetchStatus',
  'isFetched',
  'isPlaceholderData'
])

const COUNT_PARAMS = /^(count|n|total)$/

type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration

function isFunctionNode(node: ts.Node): node is FunctionNode {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  )
}

function unwrap(node: ts.Expression): ts.Expression {
  let cur = node
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isNonNullExpression(cur) ||
    ts.isSatisfiesExpression(cur)
  ) {
    cur = cur.expression
  }
  return cur
}

/** 往外走过括号、`as`、`!`，回到表达式最外面那一层。 */
function outermost(node: ts.Node): ts.Node {
  let cur = node
  while (
    ts.isParenthesizedExpression(cur.parent) ||
    ts.isAsExpression(cur.parent) ||
    ts.isNonNullExpression(cur.parent) ||
    ts.isSatisfiesExpression(cur.parent)
  ) {
    cur = cur.parent
  }
  return cur
}

function contains(root: ts.Node, targets: ReadonlySet<ts.Node>): boolean {
  if (targets.has(root)) return true
  return ts.forEachChild(root, (child) => contains(child, targets) || undefined) === true
}

function isFallbackOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken
}

function isLogicalOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.AmpersandAmpersandToken || isFallbackOperator(kind)
}

const ARITHMETIC = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken
])

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken
])

function isNullish(node: ts.Expression): boolean {
  const expr = unwrap(node)
  return (
    expr.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(expr) && expr.text === 'undefined')
  )
}

/** 注释里的豁免标记：从 `line`（0 起）往上找紧挨着的注释行。 */
function hasMarker(sf: ts.SourceFile, line: number, marker: string): boolean {
  const lines = sf.text.split('\n')
  const pattern = new RegExp(`${marker}:\\s*\\S`)
  for (let i = line - 1; i >= 0 && i >= line - 6; i--) {
    const text = lines[i].trim()
    if (!/^(\/\/|\/\*|\*|\{\/\*)/.test(text)) break
    if (pattern.test(text)) return true
  }
  return false
}

function lineIndex(node: ts.Node): number {
  return node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line
}

/** useQuery 选项里写了 `meta: { optional: '理由' }`。 */
function hasOptionalMeta(call: ts.CallExpression): boolean {
  const options = call.arguments[0]
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return false
  for (const prop of options.properties) {
    if (!ts.isPropertyAssignment(prop) || prop.name.getText() !== 'meta') continue
    if (!ts.isObjectLiteralExpression(prop.initializer)) continue
    return prop.initializer.properties.some(
      (meta) =>
        ts.isPropertyAssignment(meta) &&
        meta.name.getText() === 'optional' &&
        ts.isStringLiteralLike(meta.initializer) &&
        meta.initializer.text.trim() !== ''
    )
  }
  return false
}

interface QueryUse {
  decl: ts.VariableDeclaration
  call: ts.CallExpression
  scope: ts.Node
  /** 读过的成员名。 */
  members: Set<string>
  /** 整个查询对象被交给了别处（实参、prop、返回值、展开）：那边怎么用这里看不到。 */
  passedOut: boolean
  /** 值就是 data 的表达式节点。 */
  dataNodes: Set<ts.Node>
  /** 值是「data 或回退值」的表达式节点。 */
  fallbackNodes: Set<ts.Node>
  /** 值是「data 的条数，读不到时回退成一个数」的表达式节点。 */
  countNodes: Set<ts.Node>
  /** 读不到时会变成空列表、数字、默认值的表达式节点（回退成 null、undefined、'' 的不算）。 */
  defaultNodes: Set<ts.Node>
  refsOf: (name: ts.Identifier) => ts.Identifier[]
  /** 读失败状态的节点。 */
  failureNodes: Set<ts.Node>
  /** 读「读取中 / 失败」状态的节点，含由它们算出来的变量。 */
  statusNodes: Set<ts.Node>
}

function collectUse(
  decl: ts.VariableDeclaration,
  call: ts.CallExpression,
  checker: ts.TypeChecker
): QueryUse {
  let scope: ts.Node = decl.getSourceFile()
  for (let cur: ts.Node | undefined = decl.parent; cur; cur = cur.parent) {
    if (isFunctionNode(cur)) {
      scope = cur
      break
    }
  }
  const use: QueryUse = {
    decl,
    call,
    scope,
    members: new Set(),
    passedOut: false,
    dataNodes: new Set(),
    fallbackNodes: new Set(),
    countNodes: new Set(),
    defaultNodes: new Set(),
    refsOf: () => [],
    failureNodes: new Set(),
    statusNodes: new Set()
  }

  const identifiers: ts.Identifier[] = []
  const gather = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) identifiers.push(node)
    ts.forEachChild(node, gather)
  }
  gather(scope)
  const refsOf = (name: ts.Identifier): ts.Identifier[] => {
    const symbol = checker.getSymbolAtLocation(name)
    if (symbol === undefined) return []
    return identifiers.filter(
      (id) =>
        id !== name &&
        id.text === name.text &&
        // `{ rows }` 简写属性的符号是属性本身，要另取它指向的变量。
        (ts.isShorthandPropertyAssignment(id.parent)
          ? checker.getShorthandAssignmentValueSymbol(id.parent)
          : checker.getSymbolAtLocation(id)) === symbol
    )
  }
  use.refsOf = refsOf

  const dataAliases: ts.Identifier[] = []
  const fallbackAliases: ts.Identifier[] = []
  const statusAliases: ts.Identifier[] = []

  const readMember = (name: string, node: ts.Node): void => {
    use.members.add(name)
    if (FAILURE.has(name)) use.failureNodes.add(node)
    if (FAILURE.has(name) || PENDING.has(name)) use.statusNodes.add(node)
    if (name === 'data') use.dataNodes.add(node)
  }

  const readBinding = (pattern: ts.ObjectBindingPattern): void => {
    for (const element of pattern.elements) {
      if (element.dotDotDotToken) {
        use.passedOut = true
        continue
      }
      const prop = (element.propertyName ?? element.name).getText()
      use.members.add(prop)
      if (!ts.isIdentifier(element.name)) continue
      if (prop === 'data') {
        ;(element.initializer ? fallbackAliases : dataAliases).push(element.name)
        if (element.initializer && isRenderableDefault(element.initializer)) {
          for (const ref of refsOf(element.name)) use.defaultNodes.add(ref)
        }
      } else if (FAILURE.has(prop) || PENDING.has(prop)) {
        for (const ref of refsOf(element.name)) {
          if (FAILURE.has(prop)) use.failureNodes.add(ref)
          use.statusNodes.add(ref)
        }
      }
    }
  }

  if (ts.isObjectBindingPattern(decl.name)) readBinding(decl.name)
  else if (ts.isIdentifier(decl.name)) {
    for (const ref of refsOf(decl.name)) {
      const parent = ref.parent
      if (ts.isPropertyAccessExpression(parent) && parent.expression === ref) {
        readMember(parent.name.text, parent)
      } else if (
        ts.isElementAccessExpression(parent) &&
        parent.expression === ref &&
        ts.isStringLiteralLike(parent.argumentExpression)
      ) {
        readMember(parent.argumentExpression.text, parent)
      } else if (
        ts.isVariableDeclaration(parent) &&
        parent.initializer === ref &&
        ts.isObjectBindingPattern(parent.name)
      ) {
        readBinding(parent.name)
      } else if (!ts.isTypeQueryNode(parent)) {
        use.passedOut = true
      }
    }
  }

  // data 的别名和回退值，跟两层：`const rows = q.data`、`const list = rows ?? []`。
  const seen = new Set<ts.Identifier>()
  for (let round = 0; round < 3; round++) {
    for (const alias of dataAliases) {
      if (seen.has(alias)) continue
      seen.add(alias)
      for (const ref of refsOf(alias)) use.dataNodes.add(ref)
    }
    for (const node of use.dataNodes) {
      const direct = outermost(node)
      if (ts.isVariableDeclaration(direct.parent) && direct.parent.initializer === direct) {
        const alias = direct.parent.name
        if (ts.isIdentifier(alias) && !dataAliases.includes(alias)) dataAliases.push(alias)
        continue
      }
      // `q.data ?? []`，也包括从 data 里取出来的 `q.data?.items ?? []`。
      const { top, last } = derivedFrom(node)
      const parent = top.parent
      if (
        !ts.isBinaryExpression(parent) ||
        parent.left !== top ||
        !isFallbackOperator(parent.operatorToken.kind)
      ) {
        continue
      }
      if (isRenderableDefault(parent.right)) use.defaultNodes.add(parent)
      if (last === 'length') {
        // `q.data?.length ?? 0`：回退成一个数。回退成 null 是在说「还不知道」，不算。
        if (!isNullish(parent.right)) use.countNodes.add(parent)
        continue
      }
      use.fallbackNodes.add(parent)
      const holder = memoHolder(outermost(parent))
      if (holder !== null && !fallbackAliases.includes(holder)) fallbackAliases.push(holder)
    }
  }
  for (const alias of fallbackAliases) {
    for (const ref of refsOf(alias)) use.fallbackNodes.add(ref)
  }

  // `const loading = q.isPending || other.isPending` 这类由状态算出来的变量也算状态。
  const findStatusAliases = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      node !== decl &&
      node.initializer !== undefined &&
      ts.isIdentifier(node.name) &&
      !isFunctionNode(node.initializer) &&
      (contains(node.initializer, use.statusNodes) || contains(node.initializer, use.dataNodes))
    ) {
      // 只有判断过 data 有没有值的才算：`const rows = q.data ?? []` 不是状态。
      const viaData = !contains(node.initializer, use.statusNodes)
      if (!viaData || nullChecks(use, node.initializer).length > 0) statusAliases.push(node.name)
    }
    ts.forEachChild(node, findStatusAliases)
  }
  findStatusAliases(scope)
  for (const alias of statusAliases) {
    for (const ref of refsOf(alias)) use.statusNodes.add(ref)
  }
  return use
}

/** 回退值是不是会被当成真数据显示的那种：空列表、空对象、数字、布尔、非空字符串、常量。
 *  回退成 null、undefined、'' 是在说「还不知道」，不算。 */
function isRenderableDefault(node: ts.Expression): boolean {
  const expr = unwrap(node)
  return (
    ts.isArrayLiteralExpression(expr) ||
    ts.isObjectLiteralExpression(expr) ||
    ts.isNumericLiteral(expr) ||
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isStringLiteralLike(expr) && expr.text !== '') ||
    (ts.isIdentifier(expr) && /^[A-Z][A-Z0-9_]+$/.test(expr.text))
  )
}

/** A：回退值（或由它算出来的变量）有没有出现在渲染里：JSX 的子节点、属性，或 t() 的参数。
 *  事件处理函数里用到的不算。 */
function rendersDefault(use: QueryUse): boolean {
  const tainted = new Set<ts.Node>(use.defaultNodes)
  const done = new Set<ts.Node>()
  for (let round = 0; round < 4; round++) {
    let grew = false
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        node !== use.decl &&
        !done.has(node) &&
        node.initializer !== undefined &&
        ts.isIdentifier(node.name)
      ) {
        const init = unwrap(node.initializer)
        const isCallback =
          isFunctionNode(init) ||
          (ts.isCallExpression(init) &&
            ts.isIdentifier(init.expression) &&
            init.expression.text === 'useCallback')
        if (!isCallback && contains(node.initializer, tainted)) {
          done.add(node)
          grew = true
          for (const ref of use.refsOf(node.name)) tainted.add(ref)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(use.scope)
    if (!grew) break
  }

  const rendered = (node: ts.Node): boolean => {
    for (let cur = node; cur !== use.scope && cur.parent !== undefined; cur = cur.parent) {
      const parent = cur.parent
      if (ts.isJsxExpression(parent)) {
        const holder = parent.parent
        const isHandler =
          isFunctionNode(cur) && ts.isJsxAttribute(holder) && /^on[A-Z]/.test(holder.name.getText())
        return !isHandler
      }
      if (ts.isCallExpression(parent) && isTranslateCall(parent) && parent.expression !== cur) {
        return true
      }
    }
    return false
  }
  return [...tainted].some(rendered)
}

/** 从 data 往外走过取属性、取下标、调方法（`q.data?.items`、`q.data?.pages.flat()`），
 *  返回走到的最外层，以及最后取的属性名。 */
function derivedFrom(node: ts.Node): { top: ts.Node; last: string | null } {
  let top = outermost(node)
  let last: string | null = null
  for (;;) {
    const parent = top.parent
    if (ts.isPropertyAccessExpression(parent) && parent.expression === top) {
      last = parent.name.text
    } else if (
      (ts.isCallExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === top
    ) {
      last = null
    } else {
      return { top, last }
    }
    top = outermost(parent)
  }
}

/** 表达式赋给了哪个变量：直接赋值，或者是 `useMemo(() => 表达式, deps)` 的结果。 */
function memoHolder(whole: ts.Node): ts.Identifier | null {
  let value = whole
  const fn = ts.isReturnStatement(value.parent) ? value.parent.parent.parent : value.parent
  if (ts.isArrowFunction(fn) && ts.isCallExpression(fn.parent) && fn.parent.arguments[0] === fn) {
    const callee = fn.parent.expression
    if (ts.isIdentifier(callee) && callee.text === 'useMemo') value = outermost(fn.parent)
  }
  const holder = value.parent
  return ts.isVariableDeclaration(holder) &&
    holder.initializer === value &&
    ts.isIdentifier(holder.name)
    ? holder.name
    : null
}

/** `root` 里「判断 data 有没有值」的节点：`data === undefined`、`data == null`、`!data`，
 *  或者 data 直接当条件用。 */
function nullChecks(use: QueryUse, root: ts.Node): ts.Node[] {
  const out: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (use.dataNodes.has(node)) {
      const top = outermost(node)
      const parent = top.parent
      if (ts.isBinaryExpression(parent)) {
        const other = parent.left === top ? parent.right : parent.left
        if (EQUALITY.has(parent.operatorToken.kind) && isNullish(other)) out.push(parent)
        else if (
          parent.left === top &&
          parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        ) {
          out.push(top)
        }
      } else if (
        ts.isPrefixUnaryExpression(parent) &&
        parent.operator === ts.SyntaxKind.ExclamationToken
      ) {
        out.push(parent)
      } else if (
        (ts.isIfStatement(parent) && parent.expression === top) ||
        (ts.isConditionalExpression(parent) && parent.condition === top)
      ) {
        out.push(top)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return out
}

/** C：有没有单独判断过 data 有没有值。和「失败」写在同一条 && 链里的不算
 *  （`q.isError && data === undefined` 分不出读取中）；`!q.isError && data === undefined` 算。 */
function checksDataOutsideFailureChain(use: QueryUse): boolean {
  const asserted = new Set(
    [...use.failureNodes].filter((node) => {
      const parent = outermost(node).parent
      return !(
        ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken
      )
    })
  )
  return nullChecks(use, use.scope).some((check) => {
    let top = check
    while (
      ts.isParenthesizedExpression(top.parent) ||
      ts.isPrefixUnaryExpression(top.parent) ||
      (ts.isBinaryExpression(top.parent) &&
        top.parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    ) {
      top = top.parent
    }
    return !contains(top, asserted)
  })
}

function isTranslateCall(call: ts.CallExpression): boolean {
  const callee = call.expression
  return (
    (ts.isIdentifier(callee) && /^(t|tr)$/.test(callee.text)) ||
    (ts.isPropertyAccessExpression(callee) && callee.name.text === 't')
  )
}

/** 数量流到了哪里：JSX 文本、JSX 属性、或 t() 的 count / n / total 参数。中途进了比较或
 *  条件位置就不算显示。流进变量时把变量的引用交给 `follow` 接着追。 */
function displaySink(node: ts.Node, follow: (name: ts.Identifier) => void): ts.Node | null {
  let cur = node
  for (;;) {
    const parent = cur.parent
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isTemplateSpan(parent) ||
      ts.isTemplateExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent)
    ) {
      cur = parent
    } else if (ts.isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind
      if (ARITHMETIC.has(kind) || (isLogicalOperator(kind) && parent.right === cur)) cur = parent
      else return null
    } else if (ts.isConditionalExpression(parent)) {
      if (parent.condition === cur) return null
      cur = parent
    } else if (ts.isCallExpression(parent) && parent.arguments.some((arg) => arg === cur)) {
      cur = parent
    } else if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
      const call = parent.parent.parent
      const counted = COUNT_PARAMS.test(parent.name.getText())
      return counted && ts.isCallExpression(call) && isTranslateCall(call) ? parent : null
    } else if (ts.isJsxExpression(parent)) {
      const holder = parent.parent
      if (ts.isJsxAttribute(holder)) return holder
      return ts.isJsxElement(holder) || ts.isJsxFragment(holder) ? parent : null
    } else if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === cur &&
      ts.isIdentifier(parent.name)
    ) {
      follow(parent.name)
      return null
    } else {
      return null
    }
  }
}

function returnsEarly(statement: ts.Statement): boolean {
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true
  return ts.isBlock(statement) && statement.statements.some(returnsEarly)
}

/** 从取数量的位置往上到声明查询的函数：三元、&&、if、提前 return 的条件里有没有看过状态。 */
function isGuarded(carrier: ts.Node, sink: ts.Node, use: QueryUse): boolean {
  const looksAtState = (condition: ts.Node): boolean =>
    contains(condition, use.statusNodes) || contains(condition, use.dataNodes)
  for (let cur = carrier; cur !== use.scope && cur.parent !== undefined; cur = cur.parent) {
    const parent = cur.parent
    if (ts.isConditionalExpression(parent) && parent.condition !== cur) {
      if (looksAtState(parent.condition)) return true
    } else if (
      ts.isBinaryExpression(parent) &&
      parent.right === cur &&
      isLogicalOperator(parent.operatorToken.kind)
    ) {
      if (looksAtState(parent.left)) return true
    } else if (ts.isIfStatement(parent) && parent.expression !== cur) {
      if (looksAtState(parent.expression)) return true
    } else if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
      for (const statement of parent.statements) {
        if (statement === cur) break
        if (
          ts.isIfStatement(statement) &&
          returnsEarly(statement.thenStatement) &&
          looksAtState(statement.expression)
        ) {
          return true
        }
      }
    }
  }
  // 同一个元素的别的属性已经把状态传下去了（`count={rows.length} loading={q.isPending}`）。
  if (ts.isJsxAttribute(sink)) {
    return sink.parent.properties.some(
      (attr) => attr !== sink && ts.isJsxAttribute(attr) && contains(attr, use.statusNodes)
    )
  }
  return false
}

/** D：把回退值的条数显示出来、路径上又没看过状态的位置。 */
function unguardedCountSinks(use: QueryUse, checker: ts.TypeChecker): ts.Node[] {
  // `(q.data ?? []).length` 和 `q.data?.length ?? 0`
  const carriers: ts.Node[] = [...use.countNodes]
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'length' &&
      use.fallbackNodes.has(unwrap(node.expression))
    ) {
      carriers.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(use.scope)

  const unguarded: ts.Node[] = []
  const followed = new Set<ts.Symbol>()
  for (let i = 0; i < carriers.length; i++) {
    const carrier = carriers[i]
    const sink = displaySink(carrier, (name) => {
      const symbol = checker.getSymbolAtLocation(name)
      if (symbol === undefined || followed.has(symbol)) return
      followed.add(symbol)
      const collect = (node: ts.Node): void => {
        if (
          ts.isIdentifier(node) &&
          node !== name &&
          node.text === name.text &&
          checker.getSymbolAtLocation(node) === symbol
        ) {
          carriers.push(node)
        }
        ts.forEachChild(node, collect)
      }
      collect(use.scope)
    })
    if (sink === null || unguarded.includes(sink)) continue
    if (!isGuarded(carrier, sink, use)) unguarded.push(sink)
  }
  return unguarded
}

function isQueryResult(type: ts.Type, checker: ts.TypeChecker): boolean {
  const has = (name: string): boolean => checker.getPropertyOfType(type, name) !== undefined
  return has('data') && has('isError') && (has('isPending') || has('isLoading')) && !has('mutate')
}

function dataIsBoolean(type: ts.Type, node: ts.Node, checker: ts.TypeChecker): boolean {
  const data = checker.getPropertyOfType(type, 'data')
  if (data === undefined) return false
  const dataType = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(data, node))
  const parts = dataType.isUnion() ? dataType.types : [dataType]
  return parts.every((part) => (part.flags & ts.TypeFlags.BooleanLike) !== 0)
}

/** `file` 是报告里用的路径。 */
export function scanQueryStates(
  sf: ts.SourceFile,
  file: string,
  checker: ts.TypeChecker
): QueryStateFinding[] {
  const findings: QueryStateFinding[] = []
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit)
    if (!ts.isVariableDeclaration(node) || node.initializer === undefined) return
    const call = unwrap(node.initializer)
    // 只认调用的结果：`const q = other` 这种别名跟着原变量算。
    if (!ts.isCallExpression(call)) return
    const type = checker.getTypeAtLocation(call)
    if (!isQueryResult(type, checker)) return

    const use = collectUse(node, call, checker)
    const declLine = lineIndex(node.parent.parent)
    const name = node.name.getText().replace(/\s+/g, ' ').slice(0, 60)
    const report = (check: QueryStateCheck, at: ts.Node): void => {
      findings.push({ check, file, line: lineIndex(at) + 1, name })
    }
    const optional = hasOptionalMeta(call) || hasMarker(sf, declLine, 'query-optional')

    if (!use.passedOut && !optional) {
      const readsFailure = [...use.members].some((member) => FAILURE.has(member))
      if (use.members.has('data') && !readsFailure) {
        if (!dataIsBoolean(type, call, checker) && rendersDefault(use)) report('A', node)
      } else if (
        readsFailure &&
        ![...use.members].some((member) => PENDING.has(member)) &&
        !checksDataOutsideFailureChain(use) &&
        !hasMarker(sf, declLine, 'query-pending-ok')
      ) {
        report('C', node)
      }
    }

    for (const sink of unguardedCountSinks(use, checker)) {
      if (hasMarker(sf, lineIndex(sink), 'query-count-ok')) continue
      report('D', sink)
    }
  }
  visit(sf)
  return findings
}
