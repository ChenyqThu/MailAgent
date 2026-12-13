// 界面不直接显示内部枚举、工具 ID、环境变量名。两种形态：
//   echoFallback —— t(`prefix.${value}`, { defaultValue: value })：词表里没有时把原值回显出来。
//                   改用 enumLabel(t, prefix, value, { onUnknown })：系统封闭词表显示通用说法、
//                   原值交给 HoverTip；用户自定义的开放词表才原样显示。
//   internalName —— {row.toolName}、{block.ai_action} 这类内部名直接作 JSX 正文。
// 错误类字段（last_error、error_code…）不在名单里，归 no-raw-error-text 管。
// 名单故意不收 code、scope、target、status 这类泛词：实测会抓到配对码、表单错误等正当用法。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { unwrap, propName, isTCall, jsxName, fileMatches } = require('../lib/ast.cjs')

const BASELINE_FILE = 'raw-enum-baseline.json'
const INTERNAL_NAMES = new Set([
  'toolName',
  'tool_name',
  'envKey',
  'env_key',
  'ai_action',
  'mail_actions',
  'agentId',
  'agent_id',
  'providerId',
  'provider_id',
  'lifecycle_state',
  'trigger_kind',
  'triggerKind',
  'actor_kind',
  'sync_status'
])
const RAW_OK_ANCESTORS = new Set(['TechnicalDetails', 'CopyDetailsButton', 'code', 'pre'])
const EXEMPT_FILES = [/^src\/shared\/components\/dev\//, /^src\/electron\/renderer\/onboarding\//]

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Do not render internal enum values, tool ids or env keys as copy.' },
    messages: {
      echoFallback:
        'Unknown `{{value}}` is echoed back as the label — use enumLabel(t, prefix, value, { onUnknown }) (generic wording + raw value in a HoverTip for closed vocabularies).',
      internalName:
        "Internal name `{{name}}` rendered as copy — map it to a label (enumLabel / toolTitle / actionTypeLabel); a missing agent name falls back to t('common.unknownAgent') with the id in a HoverTip.",
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    if (fileMatches(relPathOf(context), EXEMPT_FILES)) return {}
    const sourceCode = context.sourceCode
    const baseline = createBaseline(context, BASELINE_FILE)
    const text = (node) => sourceCode.getText(unwrap(node))

    function leavesOf(expr, out = []) {
      const node = unwrap(expr)
      if (!node) return out
      if (node.type === 'ConditionalExpression') {
        leavesOf(node.consequent, out)
        leavesOf(node.alternate, out)
      } else if (node.type === 'LogicalExpression') {
        if (node.operator !== '&&') leavesOf(node.left, out)
        leavesOf(node.right, out)
      } else if (node.type === 'TemplateLiteral') {
        node.expressions.forEach((e) => leavesOf(e, out))
      } else out.push(node)
      return out
    }

    function inRawOkAncestor(node) {
      for (let cur = node.parent; cur; cur = cur.parent) {
        if (cur.type === 'JSXElement' && RAW_OK_ANCESTORS.has(jsxName(cur.openingElement))) {
          return true
        }
      }
      return false
    }

    return {
      'Program:exit': baseline.exit,
      CallExpression(node) {
        if (!isTCall(node)) return
        const key = unwrap(node.arguments[0])
        const second = unwrap(node.arguments[1])
        if (key?.type !== 'TemplateLiteral' || key.expressions.length === 0 || !second) return
        const interpolated = new Set(key.expressions.map(text))
        let fallback = second
        if (second.type === 'ObjectExpression') {
          const prop = second.properties.find(
            (p) => p.type === 'Property' && !p.computed && p.key.name === 'defaultValue'
          )
          if (!prop) return
          fallback = prop.value
        }
        const value = text(fallback)
        if (interpolated.has(value)) {
          baseline.hit({ node, messageId: 'echoFallback', data: { value } })
        }
      },
      JSXExpressionContainer(node) {
        if (node.parent.type !== 'JSXElement' && node.parent.type !== 'JSXFragment') return
        if (node.expression.type === 'JSXEmptyExpression') return
        for (const leaf of leavesOf(node.expression)) {
          const name = leaf.type === 'Identifier' ? leaf.name : propName(leaf)
          if (!name || !INTERNAL_NAMES.has(name)) continue
          if (inRawOkAncestor(node)) return
          baseline.hit({ node: leaf, messageId: 'internalName', data: { name } })
          return
        }
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
