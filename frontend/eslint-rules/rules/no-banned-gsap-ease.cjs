// motion-gsap.md §1 — forbid GSAP bounce/elastic/back eases outside approved motion tokens.

const BANNED_EASE = /^(back|elastic|bounce)(?:\.|$)/i

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid GSAP back/elastic/bounce eases'
    },
    messages: {
      bannedEase:
        'Banned GSAP ease `{{ease}}` — use default standard curve or @shared/lib/motion-tokens.'
    },
    schema: []
  },
  create(context) {
    return {
      Property(node) {
        const keyName =
          node.key.type === 'Identifier'
            ? node.key.name
            : node.key.type === 'Literal'
              ? String(node.key.value)
              : null
        if (keyName !== 'ease') return
        if (
          node.value.type === 'Literal' &&
          typeof node.value.value === 'string' &&
          BANNED_EASE.test(node.value.value.trim())
        ) {
          context.report({
            node: node.value,
            messageId: 'bannedEase',
            data: { ease: node.value.value }
          })
        }
      }
    }
  }
}
