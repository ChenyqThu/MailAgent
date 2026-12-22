// 按钮和输入框用 components/ui/ 里的统一组件，不在页面里手写原生标签。<motion.button> 也是手写。
// 存量在基线里按文件计数放行。统一组件确实不合适时，在那一处写 eslint-disable-next-line 并带理由。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { jsxName, getAttr, attrValue, fileMatches } = require('../lib/ast.cjs')

const BASELINE_FILE = 'raw-control-baseline.json'
const EXEMPT_FILES = [/^src\/shared\/components\/ui\//]
const TAG_RE = /^(?:(?:motion|m)\.)?(button|input|select|textarea)$/

const TEXT_INPUT = '<Input>'
const INPUT_BY_TYPE = {
  checkbox: '<Checkbox> (or <Switch> for an on/off setting)',
  radio: '<RadioGroup>',
  range: '<Slider>',
  submit: '<Button type="submit">',
  button: '<Button>'
}
// 没有对应的统一组件。
const INPUT_WITHOUT_COMPONENT = new Set(['file', 'hidden', 'color'])

const USE_INSTEAD = {
  button:
    '<Button> (size="icon" for icon-only), <Chip> for tags and filters, <ListRow> for list rows, <Popmenu>/<OverflowMenu> for menus, <Segmented>/<Tabs> for switching views, <Disclosure> for expand/collapse',
  select: '<Select>, or <Popmenu> for a menu of actions',
  textarea: 'a shared multi-line input — there is none yet, so add it to components/ui/ first'
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Use the shared components in components/ui/ instead of raw controls.' },
    messages: {
      rawControl:
        'Raw <{{tag}}> — use {{instead}} from @shared/components/ui/. Missing a look? Add it to that component. If none of them fits, keep the raw tag with `eslint-disable-next-line mailagent/no-raw-control -- <reason>`.',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const baseline = createBaseline(context, BASELINE_FILE)
    return {
      'Program:exit': baseline.exit,
      JSXOpeningElement(node) {
        const name = jsxName(node)
        const tag = TAG_RE.exec(name)?.[1]
        if (!tag) return
        let instead = USE_INSTEAD[tag]
        if (tag === 'input') {
          const type = attrValue(getAttr(node, 'type'))
          const value = type?.type === 'Literal' ? type.value : null
          if (INPUT_WITHOUT_COMPONENT.has(value)) return
          instead = INPUT_BY_TYPE[value] ?? TEXT_INPUT
        }
        baseline.hit({ node, messageId: 'rawControl', data: { tag: name, instead } })
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
