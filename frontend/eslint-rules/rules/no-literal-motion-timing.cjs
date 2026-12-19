// 动效时长、延迟、弹簧参数和曲线只从 @shared/lib/motion-tokens（或 @shared/lib/gsap 的 DUR）取，
// 组件里不写字面量。只在 eslint.config.mjs 里对事项、「今天」、决策、助手活动四个目录启用，
// 规则本身不判断文件路径。
//
// 按属性名判断，无法区分「动效的 duration」和别的含义的同名属性（例如会议时长）：宁可少报，
// 变量、函数返回值、跨文件常量一律放过。值为 0 的不报（减少动效分支常用）。

const { unwrap } = require('../lib/ast.cjs')
const { createBaseline, BASELINE_MESSAGES } = require('../lib/baseline.cjs')

const BASELINE_FILE = 'no-literal-motion-timing-baseline.json'

const TIMING_KEYS = new Set([
  'duration',
  'delay',
  'stagger',
  'staggerChildren',
  'delayChildren',
  'repeatDelay'
])
const SPRING_KEYS = new Set(['stiffness', 'damping', 'mass'])
const STYLE_KEYS = new Set([
  'transition',
  'transitionDuration',
  'transitionDelay',
  'animation',
  'animationDuration',
  'animationDelay'
])

// duration-200 / md:delay-[40ms] / ease-[...]；duration-fast、duration-0 不在内。
const TAILWIND_TIMING = /(?<![\w-])(?:duration|delay)-(\d+|\[[^\]]*\])/g
const TAILWIND_EASE = /(?<![\w-])ease-\[/
const TIME_VALUE = /(?<![\w.-])(\d*\.?\d+)(ms|s)(?![\w-])/g

function keyName(node) {
  if (node.computed) return null
  if (node.key.type === 'Identifier') return node.key.name
  if (node.key.type === 'Literal') return String(node.key.value)
  return null
}

/** 数字字面量（含正负号）的值；不是数字字面量返回 null。 */
function numberValue(node) {
  const n = unwrap(node)
  if (n?.type === 'Literal' && typeof n.value === 'number') return n.value
  if (n?.type === 'UnaryExpression' && (n.operator === '-' || n.operator === '+')) {
    const inner = numberValue(n.argument)
    return inner === null ? null : n.operator === '-' ? -inner : inner
  }
  return null
}

/** 字符串字面量或模板字符串的静态文本；其余返回 null。 */
function staticText(node) {
  const n = unwrap(node)
  if (n?.type === 'Literal' && typeof n.value === 'string') return n.value
  if (n?.type === 'TemplateLiteral') return n.quasis.map((q) => q.value.cooked ?? '').join(' ')
  return null
}

function hasNonZeroTime(text) {
  for (const m of text.matchAll(TIME_VALUE)) if (Number(m[1]) !== 0) return true
  return false
}

function tailwindTimingHit(text) {
  for (const m of text.matchAll(TAILWIND_TIMING)) {
    const arg = m[1]
    const isZero = arg.startsWith('[') ? /^\[0*\.?0*(ms|s)?\]$/.test(arg) : Number(arg) === 0
    if (!isZero) return m[0]
  }
  const ease = TAILWIND_EASE.exec(text)
  return ease ? 'ease-[' : null
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Motion durations, delays, spring parameters and curves must come from @shared/lib/motion-tokens.'
    },
    messages: {
      literalTiming:
        'Literal motion value `{{key}}` — take durations, delays and staggers from MOTION_TOKENS / DUR in @shared/lib/motion-tokens.',
      literalSpring:
        'Inline spring parameter `{{key}}` — use a SPRING_* constant or MOTION_TOKENS from @shared/lib/motion-tokens.',
      literalEase:
        'Literal easing curve — use EASE_* / MOTION_CURVES from @shared/lib/motion-tokens or the named `ease-standard` class.',
      literalClass:
        'Literal Tailwind timing class `{{cls}}` — use duration-fast / duration-base / duration-slow and ease-standard.',
      literalStyleTime:
        'Literal time value in `{{key}}` — build the string from MOTION_TOKENS / DUR in @shared/lib/motion-tokens.',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const baseline = createBaseline(context, BASELINE_FILE)
    const hit = (node, messageId, data) => baseline.hit({ node, messageId, data })

    function checkProperty(node) {
      const key = keyName(node)
      if (key === null) return
      const value = unwrap(node.value)
      if (!value) return

      if (TIMING_KEYS.has(key)) {
        const n = numberValue(value)
        if (n !== null && n !== 0) hit(value, 'literalTiming', { key })
      } else if (SPRING_KEYS.has(key)) {
        if (numberValue(value) !== null) hit(value, 'literalSpring', { key })
      } else if (key === 'ease') {
        if (
          value.type === 'ArrayExpression' &&
          value.elements.length > 0 &&
          value.elements.every((el) => el && numberValue(el) !== null)
        ) {
          hit(value, 'literalEase')
        } else if (value.type === 'Literal' && /cubic-bezier\(/.test(String(value.value))) {
          hit(value, 'literalEase')
        }
      } else if (STYLE_KEYS.has(key)) {
        const text = staticText(value)
        if (text !== null && hasNonZeroTime(text)) hit(value, 'literalStyleTime', { key })
      }
    }

    function checkClassText(node, text) {
      const cls = tailwindTimingHit(text)
      if (cls) hit(node, 'literalClass', { cls })
    }

    return {
      'Program:exit': baseline.exit,
      Property: checkProperty,
      Literal(node) {
        if (typeof node.value !== 'string') return
        const parent = node.parent
        if (parent && /^(Import|Export)/.test(parent.type) && parent.source === node) return
        checkClassText(node, node.value)
      },
      TemplateElement(node) {
        checkClassText(node, node.value.cooked ?? '')
      }
    }
  },
  baselineFile: BASELINE_FILE
}
