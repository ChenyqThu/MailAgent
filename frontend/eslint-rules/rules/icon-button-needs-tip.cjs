// 只有图标的按钮必须有悬停提示（<HoverTip>）。和 no-title-on-interactive 配对：
// 防止为了消掉那条 lint 直接删 title 却不补提示。纯关闭按钮（唯一子节点是 X）不要求。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { jsxName, getAttr, attrValue, unwrap, fileMatches } = require('../lib/ast.cjs')

const BASELINE_FILE = 'icon-button-tip-baseline.json'
const NOT_ICON_RE = /Kbd|Badge|Avatar|Label|Text/
const CLOSE_ICONS = new Set(['X', 'XIcon', 'CloseIcon'])
const TIP_RE = /HoverTip|Tooltip/
const ANCESTOR_DEPTH = 6
const EXEMPT_FILES = [/^src\/shared\/components\/dev\//]

/** 子节点是图标时返回图标名列表（三元、&& 里的图标也算），不是图标返回 null。 */
function iconNames(child) {
  const node = child.type === 'JSXExpressionContainer' ? unwrap(child.expression) : child
  if (!node) return null
  if (node.type === 'JSXElement') {
    const name = jsxName(node.openingElement)
    if (name === 'svg') return ['svg']
    const selfClosing = node.openingElement.selfClosing
    if (!selfClosing || !/^[A-Z]/.test(name) || NOT_ICON_RE.test(name)) return null
    // 按名字取图的图标组件（<ReportIcon name="x" />）画的也是关闭叉号。
    const glyph = attrValue(getAttr(node.openingElement, 'name'))
    return [glyph?.type === 'Literal' && glyph.value === 'x' ? 'X' : name]
  }
  if (node.type === 'ConditionalExpression') {
    const a = iconNames(node.consequent)
    const b = iconNames(node.alternate)
    return a && b ? [...a, ...b] : null
  }
  if (node.type === 'LogicalExpression' && node.operator === '&&') return iconNames(node.right)
  return null
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Icon-only buttons need a hover tip.' },
    messages: {
      iconButtonNeedsTip:
        'Icon-only button without a tip — wrap it in <HoverTip text=… asChild> (add shortcut="<id>" when it has a key).',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const baseline = createBaseline(context, BASELINE_FILE)

    function hasTipAncestor(element) {
      let depth = 0
      for (let cur = element.parent; cur && depth < ANCESTOR_DEPTH; cur = cur.parent) {
        if (cur.type !== 'JSXElement') continue
        depth += 1
        if (TIP_RE.test(jsxName(cur.openingElement))) return true
      }
      return false
    }

    /** `const trigger = <button>…</button>`（可带三元）再在别处写 `<HoverTip>{trigger}</HoverTip>`。 */
    function tippedViaVariable(element) {
      let cur = element
      while (
        cur.parent?.type === 'ConditionalExpression' ||
        cur.parent?.type === 'LogicalExpression'
      ) {
        cur = cur.parent
      }
      const decl = cur.parent
      if (decl?.type !== 'VariableDeclarator' || decl.init !== cur) return false
      return context.sourceCode
        .getDeclaredVariables(decl)
        .some((variable) => variable.references.some((ref) => hasTipAncestor(ref.identifier)))
    }

    return {
      'Program:exit': baseline.exit,
      JSXElement(node) {
        const opening = node.openingElement
        if (jsxName(opening) !== 'button') return
        // {...props} 里可能带着 title 或 aria-describedby，单文件看不出来。
        if (opening.attributes.some((attr) => attr.type === 'JSXSpreadAttribute')) return
        if (getAttr(opening, 'title') || getAttr(opening, 'aria-describedby')) return

        // 空白和 {/* 注释 */} 都不是可见内容。
        const children = node.children.filter(
          (child) =>
            !(child.type === 'JSXText' && child.value.trim() === '') &&
            !(
              child.type === 'JSXExpressionContainer' &&
              child.expression.type === 'JSXEmptyExpression'
            )
        )
        if (children.length === 0) return
        const icons = []
        for (const child of children) {
          const names = iconNames(child)
          if (!names) return
          icons.push(...names)
        }
        if (children.length === 1 && icons.every((name) => CLOSE_ICONS.has(name))) return
        if (hasTipAncestor(node) || tippedViaVariable(node)) return
        baseline.hit({ node: opening, messageId: 'iconButtonNeedsTip' })
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
