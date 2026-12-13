// TSX 里不写中文字面量（含全角标点），界面上的字都来自 i18n。
// 只看 JSX 文本、JSX 属性值和 JSX 表达式里的字符串；t() 的键和默认值、比较表达式不看。
// `.join('、')` 这类列表分隔符算（改用 formatList），带标签的全角冒号算（改用 common.labelValue）。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { unwrap, propName, fileMatches } = require('../lib/ast.cjs')

const BASELINE_FILE = 'cjk-literal-jsx-baseline.json'
// 汉字，加上 CJK 标点（、。「」）和全角字符（，：（）＝）。
const CJK_RE = /[㐀-䶿一-鿿　-〿＀-￯]/
const EXEMPT_FILES = [
  // 首次引导只有中文；dev 页不面向用户；web 落地页只做中文。
  /^src\/electron\/renderer\/onboarding\//,
  /^src\/shared\/components\/dev\//,
  /^src\/web\/LandingPage\.tsx$/
]

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'No CJK literals (including full-width punctuation) in TSX.' },
    messages: {
      cjkLiteral:
        'CJK literal in JSX — move the copy to i18n (t()); use formatList() for separators and common.labelValue for "label：value".',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const file = relPathOf(context)
    if (!file.endsWith('.tsx') || fileMatches(file, EXEMPT_FILES)) return {}
    const baseline = createBaseline(context, BASELINE_FILE)
    const hit = (node) => baseline.hit({ node, messageId: 'cjkLiteral' })

    function checkExpression(node) {
      const n = unwrap(node)
      if (!n) return
      switch (n.type) {
        case 'Literal':
          if (typeof n.value === 'string' && CJK_RE.test(n.value)) hit(n)
          return
        case 'TemplateLiteral':
          if (n.quasis.some((q) => CJK_RE.test(q.value.cooked ?? ''))) hit(n)
          n.expressions.forEach(checkExpression)
          return
        case 'ConditionalExpression':
          checkExpression(n.consequent)
          checkExpression(n.alternate)
          return
        case 'LogicalExpression':
          checkExpression(n.left)
          checkExpression(n.right)
          return
        case 'BinaryExpression':
          if (n.operator === '+') {
            checkExpression(n.left)
            checkExpression(n.right)
          }
          return
        case 'CallExpression':
          if (propName(n.callee) === 'join') n.arguments.forEach(checkExpression)
          return
        default:
      }
    }

    return {
      'Program:exit': baseline.exit,
      JSXText(node) {
        if (CJK_RE.test(node.value)) hit(node)
      },
      JSXAttribute(node) {
        if (node.value?.type === 'Literal') checkExpression(node.value)
      },
      JSXExpressionContainer(node) {
        if (node.expression.type !== 'JSXEmptyExpression') checkExpression(node.expression)
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
