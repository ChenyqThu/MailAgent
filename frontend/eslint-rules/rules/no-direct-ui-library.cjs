// lucide-react 只在 components/icons/ 里引用，@radix-ui/* 只在 components/ui/ 里引用，其他地方走这两层的出口。
// 只引类型不算。按引入的名字计数，不按 import 语句：往旧的 import 里再加一个图标也会报。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')

const BASELINE_FILE = 'direct-ui-library-baseline.json'
const LIBRARIES = [
  { source: /^lucide-react(\/|$)/, home: 'src/shared/components/icons/', messageId: 'lucide' },
  { source: /^@radix-ui\//, home: 'src/shared/components/ui/', messageId: 'radix' }
]

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'lucide-react and @radix-ui/* stay behind components/icons and components/ui.' },
    messages: {
      lucide:
        'Import icons from @shared/components/icons, not {{source}}. Missing one? Vendor it with scripts/vendor-animated-icons.mjs, or re-export the static icon from components/icons/index.ts.',
      radix:
        'Use the wrapper in @shared/components/ui/ instead of {{source}}. Missing one? Add the wrapper there.',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const file = relPathOf(context)
    const baseline = createBaseline(context, BASELINE_FILE)

    function check(node, sourceNode, specifiers) {
      const source = sourceNode?.value
      if (typeof source !== 'string') return
      const library = LIBRARIES.find((l) => l.source.test(source))
      if (!library || file.startsWith(library.home)) return
      for (const target of specifiers) {
        baseline.hit({ node: target, messageId: library.messageId, data: { source } })
      }
    }

    /** `import {} from`、`import 'x'` 没有名字，算一处。 */
    function checkNamed(node, kind) {
      if (node[kind] === 'type') return
      const values = node.specifiers.filter((s) => s[kind] !== 'type')
      check(node, node.source, node.specifiers.length === 0 ? [node] : values)
    }

    return {
      'Program:exit': baseline.exit,
      ImportDeclaration: (node) => checkNamed(node, 'importKind'),
      ExportNamedDeclaration: (node) => checkNamed(node, 'exportKind'),
      ExportAllDeclaration(node) {
        if (node.exportKind !== 'type') check(node, node.source, [node])
      },
      ImportExpression: (node) => check(node, node.source, [node])
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
