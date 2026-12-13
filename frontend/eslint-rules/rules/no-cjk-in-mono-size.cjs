// DESIGN.md §14 #2 + §16.6 — text-micro (11px mono) and text-meta (12px mono)
// are English-only by design. Enforces both:
//   Layer 1: Direct CJK literals/text in JSX children (zero tolerance).
//   Layer 2: {t('key')} whose zh-CN locale value contains CJK (ratchet baseline
//            for pre-existing files; zero tolerance on all new components/entries).
//   Layer 3: same baseline as layer 2, three more shapes that still render the key
//            at the inherited 11–12px size:
//            - descendants: JSX children (also `cond && <x/>` / ternary branches) of the
//              mono element, down to the first element that sets its own text-* size or
//              whose className can't be read statically (e.g. a useCjkMonoSwap variable);
//            - {label} where `const label = t('key')` (ternary / ?? / || inits too);
//            - the leaves of `??` / `||`, e.g. {name ?? t('key')}.
//            One report per element that renders a CJK key. Still not seen: keys built
//            in .map() callbacks, template keys below the direct children (the dynamic
//            rule covers direct children), keys passed in through props.

const fs = require('node:fs')
const path = require('node:path')
const { createBaseline, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { constInit, jsxName, unwrap } = require('../lib/ast.cjs')

const MONO_CLASSES = ['text-micro', 'text-meta']
const CJK_RANGE = /[　-〿぀-ゟ゠-ヿ㐀-䶿一-鿿豈-﫿＀-￯]/

const FRONTEND_ROOT = path.resolve(__dirname, '../..')
const ZH_LOCALE_DIR = path.join(FRONTEND_ROOT, 'src/shared/i18n/locales/zh-CN')
const BASELINE_FILE = 'cjk-mono-baseline.json'
// 自带字号的类：到这里字号不再继承外层的 text-micro / text-meta。
const SIZE_CLASS_RE =
  /^text-(?:micro|meta|aux|body|lead|subj|xs|sm|base|lg|[2-9]?xl|\[\d+(?:\.\d+)?(?:px|rem|em)\])$/
const CLASS_CALLS = new Set(['cn', 'clsx', 'cx', 'twMerge'])
const TRANSPARENT_COMPONENTS = new Set(['HoverTip', 'Fragment', 'React.Fragment'])
const MAX_VAR_DEPTH = 3

let _cachedZhMap = null

function flattenLocale(obj, prefix, out) {
  if (!obj || typeof obj !== 'object') return
  for (const [k, v] of Object.entries(obj)) {
    const nextKey = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out.set(nextKey, v)
    } else if (v && typeof v === 'object') {
      flattenLocale(v, nextKey, out)
    }
  }
}

function getZhLocaleMap() {
  if (_cachedZhMap) return _cachedZhMap
  const map = new Map()
  if (fs.existsSync(ZH_LOCALE_DIR)) {
    for (const file of fs.readdirSync(ZH_LOCALE_DIR).sort()) {
      if (!file.endsWith('.json')) continue
      try {
        const data = JSON.parse(fs.readFileSync(path.join(ZH_LOCALE_DIR, file), 'utf8'))
        flattenLocale(data, '', map)
      } catch {
        // ignore unreadable locale in isolated test context
      }
    }
  }
  _cachedZhMap = map
  return map
}

function getClassNameValue(node) {
  if (node.value?.type === 'Literal' && typeof node.value.value === 'string')
    return node.value.value
  if (node.value?.type === 'JSXExpressionContainer') {
    const expr = node.value.expression
    if (expr.type === 'TemplateLiteral') {
      return expr.quasis.map((q) => q.value?.cooked ?? '').join(' ')
    }
    if (expr.type === 'Literal' && typeof expr.value === 'string') return expr.value
    if (expr.type === 'CallExpression') {
      return expr.arguments
        .filter((a) => a.type === 'Literal' && typeof a.value === 'string')
        .map((a) => a.value)
        .join(' ')
    }
  }
  return ''
}

function hasMonoSize(classValue) {
  for (const cls of MONO_CLASSES) {
    const re = new RegExp(`(?:^|\\s)${cls}(?:$|\\s)`)
    if (re.test(classValue)) return cls
  }
  return null
}

function childContainsDirectCjk(child) {
  if (child.type === 'JSXText') return CJK_RANGE.test(child.value)
  if (child.type === 'Literal' && typeof child.value === 'string')
    return CJK_RANGE.test(child.value)
  if (child.type === 'JSXExpressionContainer') {
    const e = child.expression
    if (e.type === 'Literal' && typeof e.value === 'string') return CJK_RANGE.test(e.value)
    if (e.type === 'TemplateLiteral') {
      return e.quasis.some((q) => CJK_RANGE.test(q.value?.cooked ?? ''))
    }
  }
  return false
}

function literalTKeyIsCjk(e, zhMap) {
  if (
    e?.type === 'CallExpression' &&
    e.callee.type === 'Identifier' &&
    e.callee.name === 't' &&
    e.arguments.length >= 1 &&
    e.arguments[0].type === 'Literal' &&
    typeof e.arguments[0].value === 'string'
  ) {
    const rawKey = e.arguments[0].value
    const normalized = rawKey.includes(':') ? rawKey.split(':').slice(1).join('.') : rawKey
    const val = zhMap.get(normalized) ?? zhMap.get(rawKey)
    if (typeof val === 'string' && CJK_RANGE.test(val)) {
      return normalized
    }
  }
  return null
}

/**
 * 子孙元素是否沿用外层字号：自己写了 text-* 字号、className 读不出来、或是自带排版的组件
 * （Button、Badge……）时不沿用。只把纯包裹的组件（HoverTip、Fragment）当透明。
 */
function inheritsSize(opening) {
  const name = jsxName(opening)
  if (/^[A-Z]/.test(name) && !TRANSPARENT_COMPONENTS.has(name)) return false
  const tokens = readableClassTokens(opening)
  return tokens !== null && !tokens.some((token) => SIZE_CLASS_RE.test(token))
}

/** 静态读得出的类名；读不出（变量、成员访问、别的函数调用）时返回 null。 */
function readableClassTokens(opening) {
  const attr = opening.attributes.find(
    (a) => a.type === 'JSXAttribute' && a.name?.name === 'className'
  )
  if (!attr?.value) return []
  const parts = []
  let opaque = false
  const collect = (n) => {
    if (!n || opaque) return
    if (n.type === 'Literal') {
      if (typeof n.value === 'string') parts.push(n.value)
    } else if (n.type === 'TemplateLiteral') {
      for (const q of n.quasis) parts.push(q.value?.cooked ?? '')
      n.expressions.forEach(collect)
    } else if (n.type === 'JSXExpressionContainer') collect(n.expression)
    else if (
      n.type === 'CallExpression' &&
      n.callee.type === 'Identifier' &&
      CLASS_CALLS.has(n.callee.name)
    ) {
      n.arguments.forEach(collect)
    } else if (n.type === 'ConditionalExpression') {
      collect(n.consequent)
      collect(n.alternate)
    } else if (n.type === 'LogicalExpression') {
      if (n.operator !== '&&') collect(n.left)
      collect(n.right)
    } else if (n.type === 'ObjectExpression') {
      for (const p of n.properties) {
        if (p.type !== 'Property' || p.computed) opaque = true
        else if (p.key.type === 'Literal' && typeof p.key.value === 'string')
          parts.push(p.key.value)
        else if (p.key.type === 'Identifier') parts.push(p.key.name)
      }
    } else opaque = true
  }
  collect(attr.value)
  return opaque ? null : parts.join(' ').split(/\s+/).filter(Boolean)
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid CJK glyphs at text-micro/text-meta sizes (DESIGN.md §14 #2 / §16.6).'
    },
    messages: {
      cjk: 'CJK glyph rendered at `{{cls}}` (11–12px mono) — use text-aux (14px) for CN content.',
      cjkI18n:
        'i18n key `{{key}}` resolves to CJK in zh-CN while rendered at `{{cls}}` — use text-aux (14px).',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const zhMap = getZhLocaleMap()
    const sourceCode = context.sourceCode
    const baseline = createBaseline(context, BASELINE_FILE)

    /**
     * 表达式渲染出来的中文键：t('键')、?? / || 的叶子、指向 `const x = t('键')` 的变量。
     * 三元只在 withTernary 时看（直接子节点的三元归 no-cjk-dynamic-t-in-mono-size）。
     */
    function cjkKeyOf(expr, withTernary, depth) {
      const node = unwrap(expr)
      if (!node) return null
      const literal = literalTKeyIsCjk(node, zhMap)
      if (literal) return literal
      if (node.type === 'LogicalExpression' && node.operator !== '&&') {
        return cjkKeyOf(node.left, true, depth) ?? cjkKeyOf(node.right, true, depth)
      }
      if (node.type === 'ConditionalExpression' && withTernary) {
        return cjkKeyOf(node.consequent, true, depth) ?? cjkKeyOf(node.alternate, true, depth)
      }
      if (node.type === 'Identifier' && depth < MAX_VAR_DEPTH) {
        return cjkKeyOf(constInit(sourceCode, node), true, depth + 1)
      }
      return null
    }

    /** 这个元素的直接子节点里第一个中文键；每个元素最多报一处。 */
    function reportFirstKey(element, monoCls, withTernary) {
      for (const child of element.children) {
        if (child.type !== 'JSXExpressionContainer') continue
        const key = cjkKeyOf(child.expression, withTernary, 0)
        if (key) {
          baseline.hit({ node: child, messageId: 'cjkI18n', data: { cls: monoCls, key } })
          return
        }
      }
    }

    /**
     * 继承外层字号的子孙：直接的 JSX 子节点，和 `cond && <x/>` / 三元分支里的 JSX。
     * Fragment 也算一层（它的直接子节点同样落在外层字号里）。
     */
    function inheritingChildren(element) {
      const out = []
      const visit = (n) => {
        if (!n) return
        if (n.type === 'JSXElement') {
          if (inheritsSize(n.openingElement)) out.push(n)
        } else if (n.type === 'JSXFragment') out.push(n)
        else if (n.type === 'JSXExpressionContainer') visit(n.expression)
        else if (n.type === 'LogicalExpression') visit(n.right)
        else if (n.type === 'ConditionalExpression') {
          visit(n.consequent)
          visit(n.alternate)
        }
      }
      element.children.forEach(visit)
      return out
    }

    function checkDescendants(element, monoCls) {
      for (const child of inheritingChildren(element)) {
        reportFirstKey(child, monoCls, true)
        checkDescendants(child, monoCls)
      }
    }

    return {
      'Program:exit': baseline.exit,
      JSXOpeningElement(opening) {
        const classNameAttr = opening.attributes.find(
          (a) => a.type === 'JSXAttribute' && a.name?.name === 'className'
        )
        if (!classNameAttr) return
        const value = getClassNameValue(classNameAttr)
        const monoCls = hasMonoSize(value)
        if (!monoCls) return
        const parent = opening.parent
        if (!parent || !parent.children) return
        checkDescendants(parent, monoCls)
        for (const child of parent.children) {
          if (childContainsDirectCjk(child)) {
            context.report({
              node: child,
              messageId: 'cjk',
              data: { cls: monoCls }
            })
            return
          }
        }
        reportFirstKey(parent, monoCls, false)
      }
    }
  }
}

// 给 no-cjk-dynamic-t-in-mono-size 复用，不是规则配置的一部分。
module.exports._internals = { CJK_RANGE, getZhLocaleMap, getClassNameValue, hasMonoSize }
module.exports.baselineFile = BASELINE_FILE
