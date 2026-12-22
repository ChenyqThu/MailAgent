// vendor-animated-icons.mjs 的第二来源：AnimateIcons（@animateicons/react 发布包）。
//
// 发布包只有压缩后的 chunk，这里**只做静态解析，不执行包内代码**：读出根 svg 的元素树与
// variants，拼成一份 pqoqubbw 形状的源码，再交给同一条转换流水线做归一（tween / ICON_EASE /
// 时长收敛 / 红线自查）。静止图形以 lucide-react 同名图标为准，对不上的整份跳过。

import fs from 'node:fs'
import path from 'node:path'

import tsMod from 'typescript'

const ts = tsMod.default ?? tsMod

/** 上游图形与 lucide-react 不同的几个：改坐标 / 删元素，动画参数照旧。 */
const PATCHES = {
  // 盖子掀起时超出 24 视窗。
  'trash-2': { overflow: true },
  'book-open': {
    d: {
      'M12 5v16': 'M12 7v14',
      'M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z':
        'M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z'
    }
  },
  calendar: {
    d: { 'M8 2v3': 'M8 2v4', 'M16 2v3': 'M16 2v4', 'M3 9h18': 'M3 10h18' },
    attr: { y: { 3: '4' } },
    style: { originY: { '21px': '22px' } }
  },
  'calendar-clock': {
    d: {
      'M8 2v3': 'M8 2v4',
      'M16 2v3': 'M16 2v4',
      'M21 7.338V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2h2.338':
        'M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5',
      'M3 9h5.859': 'M3 10h5',
      'M16 14v2.2': 'M16 14v2.2l1.6 1'
    },
    drop: ['m16 16.2 1.6 1'],
    style: { originY: { '16.2px': '16px' } },
    // 上游指针延后 0.1s 起步、转 0.8s，合计超出 0.8s。
    noDelay: true
  }
}

const GEOMETRY_ATTRS = [
  'd',
  'x',
  'y',
  'width',
  'height',
  'rx',
  'ry',
  'cx',
  'cy',
  'r',
  'x1',
  'x2',
  'y1',
  'y2',
  'points'
]

/** 压缩 chunk → { t: 'path' | 'motion.path' | …, attrs, kids }（根是 svg）。 */
function readSvgTree(file) {
  const sf = ts.createSourceFile(
    'chunk.js',
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  )
  const factories = new Map()

  const value = (n, scope) => {
    if (ts.isStringLiteralLike(n)) return n.text
    if (ts.isNumericLiteral(n)) return Number(n.text)
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false
    if (ts.isParenthesizedExpression(n)) return value(n.expression, scope)
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken)
      return -value(n.operand, scope)
    // variant 写成 (i) => ({…}) 时按元素的 custom 代入，见 resolveCustom。
    if (ts.isArrowFunction(n)) return { arrow: n, scope }
    if (ts.isElementAccessExpression(n))
      return value(n.expression, scope)[value(n.argumentExpression, scope)]
    if (ts.isArrayLiteralExpression(n)) return n.elements.map((e) => value(e, scope))
    if (ts.isObjectLiteralExpression(n))
      return Object.fromEntries(
        n.properties.map((p) => {
          if (ts.isPropertyAssignment(p)) return [p.name.text, value(p.initializer, scope)]
          if (ts.isShorthandPropertyAssignment(p)) return [p.name.text, value(p.name, scope)]
          throw new Error('variants 带 spread')
        })
      )
    if (ts.isIdentifier(n) && scope.has(n.text)) return scope.get(n.text)
    if (ts.isBinaryExpression(n)) {
      const a = value(n.left, scope)
      const b = value(n.right, scope)
      if (n.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return Number((a * b).toFixed(4))
      if (n.operatorToken.kind === ts.SyntaxKind.PlusToken) return Number((a + b).toFixed(4))
    }
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      factories.has(n.expression.text)
    ) {
      const fn = factories.get(n.expression.text)
      const inner = new Map(scope)
      fn.parameters.forEach((p, i) => inner.set(p.name.text, value(n.arguments[i], scope)))
      return value(fn.body, inner)
    }
    throw new Error(`静态读不出的表达式: ${n.getText(sf).slice(0, 60)}`)
  }

  let component = null
  const findComponent = (n) => {
    if (component) return
    const first = ts.isCallExpression(n) ? n.arguments[0] : null
    if (first && ts.isArrowFunction(first) && first.parameters.length === 2) component = first
    else ts.forEachChild(n, findComponent)
  }
  findComponent(sf)
  if (!component) throw new Error('认不出组件')

  // duration 是包里的倍速参数，按缺省 1 代入。
  const scope = new Map()
  for (const el of component.parameters[0].name.elements)
    if ((el.propertyName ?? el.name).getText(sf) === 'duration') scope.set(el.name.getText(sf), 1)

  const controls = new Set()
  for (const st of component.body.statements) {
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) {
      const init = d.initializer
      if (!init) continue
      if (ts.isArrowFunction(init)) factories.set(d.name.getText(sf), init)
      else if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init))
        scope.set(d.name.getText(sf), value(init, scope))
      else controls.add(d.name.getText(sf))
    }
  }

  const element = (n) => {
    const [tag, props] = n.arguments
    const t = ts.isStringLiteral(tag) ? tag.text : `motion.${tag.name.text}`
    const attrs = {}
    let kids = []
    for (const p of props.properties) {
      const key = p.name.text
      if (tag.name?.text === 'svg' && key !== 'children' && !ROOT_KEEP.has(key)) continue
      if (key === 'children') {
        const c = p.initializer
        kids = (ts.isArrayLiteralExpression(c) ? [...c.elements] : [c]).map(element)
      } else if (key === 'animate') {
        const name = p.initializer.getText(sf)
        if (!controls.has(name)) throw new Error(`animate=${name} 不是 controls`)
        attrs.animate = { control: name }
      } else attrs[key] = value(p.initializer, scope)
    }
    if (attrs.custom !== undefined) {
      attrs.variants = resolveCustom(attrs.variants, attrs.custom)
      delete attrs.custom
    }
    return { t, attrs, kids }
  }

  const resolveCustom = (v, custom) => {
    if (v?.arrow) {
      const inner = new Map(v.scope)
      inner.set(v.arrow.parameters[0].name.getText(sf), custom)
      return value(v.arrow.body, inner)
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveCustom(x, custom)]))
  }

  let svg = null
  const findSvg = (n) => {
    if (svg) return
    const tag = ts.isCallExpression(n) ? n.arguments[0] : null
    if (tag && ts.isPropertyAccessExpression(tag) && tag.name.text === 'svg') svg = element(n)
    else ts.forEachChild(n, findSvg)
  }
  findSvg(component)
  if (!svg) throw new Error('找不到根 svg')
  return svg
}

function applyPatch(node, patch) {
  node.kids = node.kids.filter((k) => !patch.drop?.includes(k.attrs.d))
  for (const kid of node.kids) {
    const { attrs } = kid
    if (patch.d?.[attrs.d]) {
      // path 形变动画的 variants 里不会重复静止 d，这里只改元素本身。
      attrs.d = patch.d[attrs.d]
    }
    if (patch.noDelay) delete attrs.variants?.animate?.transition?.delay
    for (const [key, map] of Object.entries(patch.attr ?? {}))
      if (map[attrs[key]]) attrs[key] = map[attrs[key]]
    for (const [key, map] of Object.entries(patch.style ?? {}))
      if (map[attrs.style?.[key]]) attrs.style[key] = map[attrs.style[key]]
    applyPatch(kid, patch)
  }
}

/** 静止时看不见的元素（只在动画里出现）不算静止图形。 */
const hiddenAtRest = (node) => node.attrs.variants?.normal?.opacity === 0

const shapeKey = (tag, attrs) =>
  `${tag} ${GEOMETRY_ATTRS.filter((k) => attrs[k] !== undefined)
    .map((k) => `${k}=${attrs[k]}`)
    .join(';')}`

function visibleShapes(node) {
  if (hiddenAtRest(node)) return []
  const tag = node.t.replace('motion.', '')
  if (tag === 'svg' || tag === 'g') return node.kids.flatMap(visibleShapes)
  return [shapeKey(tag, node.attrs)]
}

function lucideShapes(name, lucideDir) {
  const src = fs.readFileSync(path.join(lucideDir, `${name}.mjs`), 'utf8')
  const alias = src.match(/export \{ default \} from '\.\/([\w-]+)\.mjs'/)
  if (alias) return lucideShapes(alias[1], lucideDir)
  const nodes = src.match(/const __iconNode = \[([\s\S]*?)\n\];/)[1]
  return [...nodes.matchAll(/\[\s*"(\w+)",\s*\{([\s\S]*?)\}\s*\]/g)].map(([, tag, body]) =>
    shapeKey(
      tag,
      Object.fromEntries([...body.matchAll(/([\w-]+): "([^"]*)"/g)].map((m) => [m[1], m[2]]))
    )
  )
}

const jsxAttrs = (attrs) =>
  Object.entries(attrs)
    .map(([k, v]) => {
      if (k === 'animate') return `animate={${v.control}}`
      return typeof v === 'string' ? `${k}="${v}"` : `${k}={${JSON.stringify(v)}}`
    })
    .join(' ')

const jsx = (node) =>
  node.kids.length
    ? `<${node.t} ${jsxAttrs(node.attrs)}>${node.kids.map(jsx).join('')}</${node.t}>`
    : `<${node.t} ${jsxAttrs(node.attrs)} />`

/** 根 svg 上由 IconShell 提供的属性，不带进源码。 */
const ROOT_KEEP = new Set(['animate', 'variants', 'transition', 'style'])

/** 一个图标 → pqoqubbw 形状的源码。静止图形与 lucide-react 对不上即抛错。 */
export function readAnimateIcon(name, packageDir, lucideDir) {
  const dist = path.join(packageDir, 'dist')
  const entry = fs.readFileSync(path.join(dist, 'icons/lucide', `${name}-icon.js`), 'utf8')
  const chunk = [...entry.matchAll(/"\.\.\/\.\.\/(chunk-\w+\.js)"/g)]
    .map((m) => path.join(dist, m[1]))
    .find((f) => fs.readFileSync(f, 'utf8').includes('.displayName='))
  const svg = readSvgTree(chunk)
  if (PATCHES[name]) applyPatch(svg, PATCHES[name])
  if (PATCHES[name]?.overflow) svg.attrs.style = { overflow: 'visible' }

  const want = lucideShapes(name, lucideDir).sort().join('\n')
  const got = visibleShapes(svg).sort().join('\n')
  if (want !== got) throw new Error(`静止图形与 lucide-react 不一致:\n${got}\n-- lucide:\n${want}`)

  const controls = [...new Set(JSON.stringify(svg).match(/(?<="control":")\w+/g) ?? [])]
  const startAll = controls.map((c) => `${c}.start('animate')`).join('; ')
  const stopAll = controls.map((c) => `${c}.start('normal')`).join('; ')
  return `const Icon = forwardRef((props, ref) => {
  ${controls.map((c) => `const ${c} = useAnimation()`).join('\n  ')}
  useImperativeHandle(ref, () => ({
    startAnimation: () => { ${startAll} },
    stopAnimation: () => { ${stopAll} }
  }))
  return (
    <svg viewBox="0 0 24 24" fill="none" ${jsxAttrs(svg.attrs)}>${svg.kids.map(jsx).join('')}</svg>
  )
})
`
}
