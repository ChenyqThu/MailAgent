// 圆角只有 5、6、8、12 和圆形（tokens.css 的 --r-*）。查 rounded-* 类名和行内 borderRadius。
//   放行：rounded-[var(--r-…)]（含 calc()、min() 里引用它的同心写法）、数值相同的 md(6) lg(8) xl(12)、
//         full、none、inherit，以及它们的方向变体；行内的 0、'50%' 和表示圆形的大数字。
// 存量在基线里按文件计数放行；大于 18px 的类名不进基线，出现就报。

const { createBaseline, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { unwrap } = require('../lib/ast.cjs')

const BASELINE_FILE = 'radius-baseline.json'
const CLASS_RE = /^rounded(?:-(?:[trblse]|tl|tr|bl|br|ss|se|es|ee))?(?:-(.+))?$/
const ALLOWED_NAMES = new Set(['md', 'lg', 'xl', 'full', 'none', '[inherit]'])
const TOKEN_RE = /var\(--r-/
const INLINE_KEY_RE = /^border(?:(?:Top|Bottom)(?:Left|Right)|(?:Start|End)(?:Start|End))?Radius$/
const MAX_PX = 18
/** 行内写 99、999、9999 都是「圆形」。 */
const CIRCLE_MIN = 99

/** 去掉 `hover:`、`data-[state=open]:`、`[&_a]:` 这类前缀和 `!`；方括号里的冒号不算分隔。 */
function utilityOf(token) {
  let depth = 0
  let start = 0
  for (let i = 0; i < token.length; i += 1) {
    if (token[i] === '[') depth += 1
    else if (token[i] === ']') depth -= 1
    else if (token[i] === ':' && depth === 0) start = i + 1
  }
  return token.slice(start).replace(/^!/, '')
}

function classPx(value) {
  if (value === '3xl') return 24
  const m = /^\[(\d*\.?\d+)(px|rem)\]$/.exec(value ?? '')
  return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : 0
}

function isHardCoded(node) {
  const n = unwrap(node)
  if (!n) return false
  if (n.type === 'ConditionalExpression') {
    return isHardCoded(n.consequent) || isHardCoded(n.alternate)
  }
  if (n.type === 'LogicalExpression') return isHardCoded(n.left) || isHardCoded(n.right)
  if (n.type !== 'Literal') return false
  if (typeof n.value === 'number') return n.value !== 0 && n.value < CIRCLE_MIN
  if (typeof n.value !== 'string' || TOKEN_RE.test(n.value)) return false
  return [...n.value.matchAll(/(\d*\.?\d+)(?:px|r?em)/g)].some(
    ([, num]) => Number(num) !== 0 && Number(num) < CIRCLE_MIN
  )
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Corner radius comes from the --r-* scale in tokens.css.' },
    messages: {
      offScale:
        'Radius `{{cls}}` is not on the scale — use rounded-[var(--r-small|tag|ctl|row|card|pop)] (5/6/8/8/12/12px) or rounded-full. Nested corners: rounded-[calc(var(--r-card)-<gap>px)].',
      tooLarge:
        'Radius `{{cls}}` exceeds 18px — use rounded-[var(--r-card)] / rounded-[var(--r-pop)] (12px) or rounded-full.',
      inline:
        "Hard-coded {{key}} — use a token ('var(--r-ctl)' and friends in tokens.css), '50%' for a circle, or a rounded-* class.",
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const baseline = createBaseline(context, BASELINE_FILE)

    function checkClasses(node, text) {
      if (!text.includes('rounded')) return
      for (const token of text.split(/\s+/)) {
        const cls = utilityOf(token)
        const m = CLASS_RE.exec(cls)
        if (!m) continue
        const value = m[1]
        // 模板字符串把方括号切断时读不出取值。
        if (value?.startsWith('[') && !value.endsWith(']')) continue
        if (ALLOWED_NAMES.has(value) || TOKEN_RE.test(value ?? '')) continue
        if (classPx(value) > MAX_PX) context.report({ node, messageId: 'tooLarge', data: { cls } })
        else baseline.hit({ node, messageId: 'offScale', data: { cls } })
      }
    }

    return {
      'Program:exit': baseline.exit,
      Literal(node) {
        if (typeof node.value === 'string') checkClasses(node, node.value)
      },
      TemplateElement: (node) => checkClasses(node, node.value.cooked ?? ''),
      Property(node) {
        const key = node.key.type === 'Identifier' && !node.computed ? node.key.name : node.key.value
        if (typeof key !== 'string' || !INLINE_KEY_RE.test(key)) return
        if (isHardCoded(node.value)) baseline.hit({ node, messageId: 'inline', data: { key } })
      }
    }
  }
}

module.exports.baselineFiles = { [BASELINE_FILE]: ['offScale', 'inline'] }
