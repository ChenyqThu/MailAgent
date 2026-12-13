// 键位的几项源码测试（接线、⌘K 覆盖、界面可见）共用的扫描：同一次 AST 遍历、同一张排除表，
// 三项测试对「这个 id 出现在哪种位置」的判断不会各说各话。

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

const SRC = resolve(__dirname, '../../src')

/** 不扫的文件：键位表自己、列出全部键位的帮助面板、文案、开发用页面，以及不是界面的进程。 */
export const EXCLUDED_FILES: readonly RegExp[] = [
  /^shared\/keymap\.ts$/,
  /^shared\/components\/keyboard\/KeyboardHelp/,
  /^shared\/components\/dev\//,
  /^shared\/i18n\//,
  /^ai-gateway\//,
  /^electron\/(main|preload)\//
]

/** 只接线或匹配按键的调用，id 在第几个参数。出现在这里的 id 不算「界面上看得见」。 */
export const REGISTER_CALLS: Readonly<Record<string, number>> = {
  useKeymapShortcut: 0,
  useKeymapAction: 0,
  useKeymapPresence: 0,
  matchesKeymap: 1
}

/** 显示键位的位置只认这几种：这些组件的 `shortcut` 属性、对象字面量的 `shortcutId`（菜单项、
 *  导航入口）、`shortcutDisplay(...)` 调用。别的写法（含 shortcutHint）一律不算看得见。 */
export const VISIBLE_COMPONENTS: ReadonlySet<string> = new Set([
  'HoverTip',
  'Kbd',
  'KbdHint',
  'RowHint',
  'MenuKbd',
  'GhostBtn',
  'FmtBtn',
  'SessionSearchBox'
])
const VISIBLE_PROPERTY = 'shortcutId'
const VISIBLE_CALL = 'shortcutDisplay'

/** ⌘K 命令的 `shortcut: '<id>'`，只认登记 ⌘K 命令的文件（调了 useRegisterPaletteCommands，或是
 *  全局命令表）：别的文件里同名属性多半是菜单项。导航入口的 `shortcutId` 经「跳转」组进 ⌘K。 */
const PALETTE_PROPERTY = 'shortcut'
const PALETTE_REGISTER_CALL = 'useRegisterPaletteCommands'
const GLOBAL_COMMANDS = 'shared/components/command/paletteCommands.ts'
const NAV_REGISTRY = 'shared/navigation/registry.ts'

export interface KeymapSites {
  /** 有 handler 或在场登记的 id → 文件。 */
  registered: Map<string, Set<string>>
  /** 经 useKeymapAction 登记（按键和 ⌘K 一起）的 id → 文件。 */
  actions: Map<string, Set<string>>
  /** 手工登记的 ⌘K 命令带着的 id → 文件。 */
  paletteCommands: Map<string, Set<string>>
  /** 在界面上显示键位的 id → 文件。 */
  visible: Map<string, Set<string>>
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return walk(path)
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text
  return undefined
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/** 扫一份源码。`ids` 之外的字符串不记。导出给测试直接喂片段。 */
export function scanKeymapSource(
  file: string,
  source: string,
  ids: ReadonlySet<string>,
  into: KeymapSites
): void {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )

  // 同文件里的常量表（`const KEYS = { resolve: 'todayResolve', … }`），引用它等于引用表里全部 id。
  let registersPalette = file === GLOBAL_COMMANDS
  const findRegister = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && calleeName(node) === PALETTE_REGISTER_CALL) {
      registersPalette = true
    }
    if (!registersPalette) ts.forEachChild(node, findRegister)
  }
  findRegister(sf)

  const tables = new Map<string, ts.Expression>()
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue
      const init = unwrap(decl.initializer)
      if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) {
        tables.set(decl.name.text, init)
      }
    }
  }

  const idsIn = (expr: ts.Node, seen = new Set<string>(), intoCalls = true): string[] => {
    const found: string[] = []
    const visit = (node: ts.Node): void => {
      if (!intoCalls && ts.isCallExpression(node)) return
      if (ts.isStringLiteralLike(node) && ids.has(node.text)) found.push(node.text)
      if (ts.isIdentifier(node) && tables.has(node.text) && !seen.has(node.text)) {
        seen.add(node.text)
        found.push(...idsIn(tables.get(node.text)!, seen, intoCalls))
      }
      ts.forEachChild(node, visit)
    }
    visit(expr)
    return found
  }

  const shorthandCallArgs = (prop: ts.ShorthandPropertyAssignment): ts.Expression[] => {
    let fn: ts.Node | undefined = prop.parent
    while (fn !== undefined && !ts.isArrowFunction(fn) && !ts.isFunctionDeclaration(fn)) {
      fn = fn.parent
    }
    if (fn === undefined) return []
    const index = fn.parameters.findIndex(
      (param) => ts.isIdentifier(param.name) && param.name.text === prop.name.text
    )
    const name = ts.isFunctionDeclaration(fn)
      ? fn.name?.text
      : ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)
        ? fn.parent.name.text
        : undefined
    if (index < 0 || name === undefined) return []
    const args: ts.Expression[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && calleeName(node) === name && node.arguments[index]) {
        args.push(node.arguments[index])
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    return args
  }

  const add = (
    map: Map<string, Set<string>>,
    expr: ts.Node | undefined,
    intoCalls = true
  ): void => {
    if (expr === undefined) return
    for (const id of idsIn(expr, new Set(), intoCalls)) {
      const files = map.get(id) ?? new Set<string>()
      files.add(file)
      map.set(id, files)
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      if (name !== undefined && name in REGISTER_CALLS) {
        const arg = node.arguments[REGISTER_CALLS[name]]
        add(into.registered, arg)
        if (name === 'useKeymapAction') add(into.actions, arg)
      } else if (name === VISIBLE_CALL) {
        add(into.visible, node.arguments[0])
      }
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const tag = node.parent.parent.tagName.getText(sf)
      if (node.name.text === 'shortcut' && VISIBLE_COMPONENTS.has(tag)) {
        add(into.visible, node.initializer)
      }
    } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === VISIBLE_PROPERTY) {
        add(into.visible, node.initializer)
        if (file === NAV_REGISTRY) add(into.paletteCommands, node.initializer)
      } else if (node.name.text === PALETTE_PROPERTY && registersPalette) {
        // `shortcut: shortcutDisplay('x')` 是菜单项的旧写法，不是 ⌘K 命令：不看调用里面。
        add(into.paletteCommands, node.initializer, false)
      }
    } else if (
      registersPalette &&
      ts.isShorthandPropertyAssignment(node) &&
      node.name.text === PALETTE_PROPERTY &&
      !ts.isObjectBindingPattern(node.parent)
    ) {
      // 同文件的命令构造函数 `(…, shortcut) => ({ …, shortcut })`：取各处调用传进来的 id。
      for (const arg of shorthandCallArgs(node)) add(into.paletteCommands, arg, false)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

export function emptyKeymapSites(): KeymapSites {
  return {
    registered: new Map(),
    actions: new Map(),
    paletteCommands: new Map(),
    visible: new Map()
  }
}

/** 扫整个 src（排除表之外）。 */
export function scanKeymapSites(ids: ReadonlySet<string>): KeymapSites {
  const sites = emptyKeymapSites()
  for (const path of walk(SRC)) {
    const file = relative(SRC, path).split('\\').join('/')
    if (EXCLUDED_FILES.some((pattern) => pattern.test(file))) continue
    scanKeymapSource(file, readFileSync(path, 'utf8'), ids, sites)
  }
  return sites
}

// ── ⌘K 的登记点 ────────────────────────────────────────────────────────────

export interface PaletteSurfaceSite {
  file: string
  /** useRegisterPaletteCommands 的第一个参数；模板串取开头的固定部分加 `*`。 */
  scope: string
  /** 命令数组里的 id；模板串（`quick-${x}`）记成 `quick-*`。 */
  ids: string[]
}

function literalOrPrefix(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node)) return `${node.head.text}*`
  return undefined
}

/** 扫一份源码里的 useRegisterPaletteCommands 调用。命令数组可以直接写，也可以是同文件的变量、
 *  useMemo 的返回值或同文件函数的返回值；跨文件构造的要在清单里用 `via` 指到构造它的文件。 */
export function scanPaletteSurfaceSource(file: string, source: string): PaletteSurfaceSite[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const bindings = new Map<string, ts.Node[]>()
  const bind = (name: string, node: ts.Node | undefined): void => {
    if (node !== undefined) bindings.set(name, [...(bindings.get(name) ?? []), node])
  }
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      bind(node.name.text, node.initializer)
    } else if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      bind(node.name.text, node.body)
    }
    ts.forEachChild(node, collect)
  }
  collect(sf)

  const commandIds = (root: ts.Node): string[] => {
    const ids = new Set<string>()
    const seen = new Set<string>()
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'id') {
        const id = literalOrPrefix(node.initializer)
        if (id !== undefined) ids.add(id)
      }
      if (ts.isIdentifier(node) && bindings.has(node.text) && !seen.has(node.text)) {
        seen.add(node.text)
        for (const bound of bindings.get(node.text)!) visit(bound)
      }
      ts.forEachChild(node, visit)
    }
    visit(root)
    return [...ids]
  }

  const sites: PaletteSurfaceSite[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && calleeName(node) === 'useRegisterPaletteCommands') {
      const [scopeArg, commandsArg] = node.arguments
      const scope = scopeArg === undefined ? undefined : literalOrPrefix(scopeArg)
      if (scope !== undefined && commandsArg !== undefined) {
        sites.push({ file, scope, ids: commandIds(commandsArg) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return sites
}

/** 一份源码里所有 `id: '…'`（含模板串前缀）。全局命令表、跨文件的命令构造函数用它。 */
export function scanCommandIds(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const ids = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'id') {
      const id = literalOrPrefix(node.initializer)
      if (id !== undefined) ids.add(id)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return [...ids]
}

export function readSource(file: string): string {
  return readFileSync(join(SRC, file), 'utf8')
}

/** 全部 useRegisterPaletteCommands 登记点（排除表之外）。 */
export function scanPaletteSurfaces(): PaletteSurfaceSite[] {
  return walk(SRC).flatMap((path) => {
    const file = relative(SRC, path).split('\\').join('/')
    if (EXCLUDED_FILES.some((pattern) => pattern.test(file))) return []
    return scanPaletteSurfaceSource(file, readFileSync(path, 'utf8'))
  })
}
