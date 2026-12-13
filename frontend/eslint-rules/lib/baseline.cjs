// 按文件计数的存量基线：`eslint-rules/<名字>-baseline.json` 写 `{ "相对 frontend 的路径": 次数 }`。
// 规则每命中一处调用 hit()：超出基线的那几处照常报错；Program:exit 时命中数少于基线，
// 报一条 baselineStale，要求把基线降到实际值。这样基线只降不升，修掉的违例不会悄悄回流。
//
// 用法（规则里）：
//   const { createBaseline, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
//   meta.messages: { ...自己的, ...BASELINE_MESSAGES }
//   const baseline = createBaseline(context, 'xxx-baseline.json')
//   命中时 baseline.hit({ node, messageId, data })；返回的 visitor 里挂 'Program:exit': baseline.exit
//   module.exports.baselineFile = 'xxx-baseline.json'（tests/eslint-rules.baselines.test.ts 靠它找到规则）
// 一条规则按 messageId 分两份基线时，各建一个 createBaseline，exit 都要调，并导出
//   module.exports.baselineFiles = { 'a-baseline.json': ['messageIdA'], 'b-baseline.json': ['messageIdB'] }
//
// 环境变量 MAILAGENT_BASELINE_COUNT_ALL=1 时把基线当作空的（每一处命中都报），
// 只给 eslint-rules/sync-baselines.cjs 按实际值重写基线用。

const fs = require('node:fs')
const path = require('node:path')

const FRONTEND_ROOT = path.resolve(__dirname, '../..')
const RULES_DIR = path.resolve(__dirname, '..')

const BASELINE_MESSAGES = {
  baselineStale:
    '{{file}} has {{actual}} legacy hit(s) but {{baseline}} allows {{allowed}} — lower the baseline to {{actual}} (delete the key at 0).'
}

const cache = new Map()

function loadBaseline(baselinePath) {
  if (cache.has(baselinePath)) return cache.get(baselinePath)
  let data = {}
  if (fs.existsSync(baselinePath)) {
    try {
      data = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
    } catch {
      data = {}
    }
  }
  cache.set(baselinePath, data)
  return data
}

function relPathOf(context) {
  const raw = (context.filename ?? context.getFilename()).split('\\').join('/')
  return path.isAbsolute(raw) ? path.relative(FRONTEND_ROOT, raw).split('\\').join('/') : raw
}

/** baselineFile 是 eslint-rules/ 下的文件名，或绝对路径（测试用）。 */
function createBaseline(context, baselineFile) {
  const baselinePath = path.isAbsolute(baselineFile)
    ? baselineFile
    : path.join(RULES_DIR, baselineFile)
  const file = relPathOf(context)
  const entry =
    process.env.MAILAGENT_BASELINE_COUNT_ALL === '1' ? undefined : loadBaseline(baselinePath)[file]
  const allowed = typeof entry === 'number' ? entry : 0
  let seen = 0
  return {
    hit(descriptor) {
      seen += 1
      if (seen > allowed) context.report(descriptor)
    },
    exit(node) {
      if (seen >= allowed) return
      context.report({
        node,
        loc: { line: 1, column: 0 },
        messageId: 'baselineStale',
        data: {
          file,
          actual: String(seen),
          allowed: String(allowed),
          baseline: path.basename(baselinePath)
        }
      })
    }
  }
}

module.exports = { createBaseline, relPathOf, BASELINE_MESSAGES }
