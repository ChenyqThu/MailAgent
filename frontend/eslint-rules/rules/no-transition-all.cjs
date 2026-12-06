// motion-gsap.md §1 + DESIGN.md §18.2 — forbid `transition-all` and `transition: all`.
// Explicit property transitions prevent accidental layout-thrashing animations.

const TAILWIND_TRANSITION_ALL = /(?:^|[\s:!/])transition-all(?=$|[\s])/
const CSS_TRANSITION_ALL = /\btransition\s*:\s*all\b/i

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid transition-all / transition: all in renderer code'
    },
    messages: {
      noTransitionAll:
        'Banned `transition-all` — specify explicit GPU-safe transition properties instead.'
    },
    schema: []
  },
  create(context) {
    function check(node, value) {
      if (TAILWIND_TRANSITION_ALL.test(value) || CSS_TRANSITION_ALL.test(value)) {
        context.report({ node, messageId: 'noTransitionAll' })
      }
    }
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value)
      },
      TemplateElement(node) {
        check(node, node.value?.cooked ?? '')
      }
    }
  }
}
