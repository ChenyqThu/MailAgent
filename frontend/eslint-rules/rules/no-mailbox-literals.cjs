// CLAUDE.md mailbox semantics rule — force callers through @shared/lib/mailboxSemantics
// instead of ad-hoc string comparisons against mailbox variants.
// IMAP protocol literal 'INBOX' (e.g. imap_name.toUpperCase() === 'INBOX') is allowed.

const BANNED_VARIANTS = new Set([
  '收件箱',
  '发件箱',
  '已发送',
  '已发送邮件',
  '草稿箱',
  '草稿',
  '存档',
  'Sent',
  'Sent Messages',
  'Sent Items',
  'Drafts'
])

const EXEMPT_FILES = [/mailboxSemantics\.ts$/, /\/locales\//, /\.gen\.ts$/]

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid hardcoded mailbox literal comparisons outside mailboxSemantics.ts'
    },
    messages: {
      noMailboxLiteral:
        'Hardcoded mailbox literal comparison `{{value}}` — use @shared/lib/mailboxSemantics helpers.'
    },
    schema: []
  },
  create(context) {
    const filename = (context.filename ?? context.getFilename()).split('\\').join('/')
    if (EXEMPT_FILES.some((re) => re.test(filename))) return {}

    return {
      BinaryExpression(node) {
        if (!['===', '!==', '==', '!='].includes(node.operator)) return
        for (const side of [node.left, node.right]) {
          if (side.type === 'Literal' && typeof side.value === 'string' && BANNED_VARIANTS.has(side.value)) {
            context.report({
              node: side,
              messageId: 'noMailboxLiteral',
              data: { value: side.value }
            })
          }
        }
      },
      SwitchCase(node) {
        if (
          node.test &&
          node.test.type === 'Literal' &&
          typeof node.test.value === 'string' &&
          BANNED_VARIANTS.has(node.test.value)
        ) {
          context.report({
            node: node.test,
            messageId: 'noMailboxLiteral',
            data: { value: node.test.value }
          })
        }
      },
      CallExpression(node) {
        if (
          node.callee.type === 'MemberExpression' &&
          node.callee.property.type === 'Identifier' &&
          node.callee.property.name === 'includes' &&
          node.callee.object.type === 'ArrayExpression'
        ) {
          const matched = node.callee.object.elements.filter(
            (el) => el && el.type === 'Literal' && typeof el.value === 'string' && BANNED_VARIANTS.has(el.value)
          )
          if (matched.length >= 1) {
            context.report({
              node: node.callee.object,
              messageId: 'noMailboxLiteral',
              data: { value: matched.map((el) => el.value).join(', ') }
            })
          }
        }
      }
    }
  }
}
