// eslint-rules/*-baseline.json 是「存量放行」的按文件计数基线，只降不升。lint 只在单个文件
// 超出或低于基线时报错；这里再用 ESLint API 只开对应规则跑一遍，要求：
//   - 每份基线都有一条规则认领（规则模块导出 baselineFile）；
//   - 基线里的文件都还在，且实际命中数与基线完全相等（规则既不报超出、也不报 baselineStale）；
//   - 基线之外抽样的文件命中数为 0。
// 抽样而不是全量，是为了把耗时压在几秒内；全量由 CI 的 eslint 步骤覆盖。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint, type Rule } from 'eslint'
import { describe, expect, test } from 'vitest'

const require = createRequire(import.meta.url)
const plugin = require('../eslint-rules/index.cjs') as {
  rules: Record<
    string,
    Rule.RuleModule & { baselineFile?: string; baselineFiles?: Record<string, string[]> }
  >
}

const FRONTEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RULES_DIR = join(FRONTEND_ROOT, 'eslint-rules')
const SAMPLE_SIZE = 120

function listSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listSourceFiles(full))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(relative(FRONTEND_ROOT, full).split('\\').join('/'))
    }
  }
  return out
}

/** 等距抽样，结果稳定：同一份源码每次抽到同一批文件。 */
function sample(files: string[], size: number): string[] {
  const sorted = [...files].sort()
  if (sorted.length <= size) return sorted
  const step = sorted.length / size
  return Array.from({ length: size }, (_, i) => sorted[Math.floor(i * step)])
}

const baselineFiles = readdirSync(RULES_DIR).filter((f) => f.endsWith('-baseline.json'))
// 一条规则通常认领一份基线（baselineFile）；按 messageId 分档的规则认领多份（baselineFiles）。
const rulesWithBaseline = Object.entries(plugin.rules).flatMap(([name, def]) => {
  const files = def.baselineFiles
    ? Object.keys(def.baselineFiles)
    : def.baselineFile
      ? [def.baselineFile]
      : []
  return files.map((baselineFile) => [name, { baselineFile }] as const)
})

// 零容忍的规则（及按 messageId 分档规则里零容忍的那一档）不设基线，任何一处命中都直接报错。
const ZERO_TOLERANCE: Record<string, readonly string[] | 'all'> = {
  'failure-toast-exit': 'all',
  'mutation-trigger-needs-pending': 'all',
  'no-cjk-literal-in-jsx': 'all',
  'refetch-says-reload': 'all',
  'no-adhoc-scrim': 'all',
  'no-title-on-interactive': ['shortcutInTitle'],
  'radius-from-scale': ['tooLarge']
}

describe('eslint baselines', () => {
  test('每份基线都有规则认领', () => {
    const claimed = rulesWithBaseline.map(([, def]) => def.baselineFile).sort()
    expect(claimed).toEqual([...baselineFiles].sort())
  })

  test('零容忍规则不认领基线', () => {
    const leaks = Object.entries(ZERO_TOLERANCE).flatMap(([name, scope]) => {
      const def = plugin.rules[name]
      if (!def) return [`${name}: 规则不存在`]
      if (scope === 'all') {
        return def.baselineFile || def.baselineFiles ? [`${name}: 带基线`] : []
      }
      const counted = Object.values(def.baselineFiles ?? {}).flat()
      return scope.filter((id) => counted.includes(id)).map((id) => `${name}/${id}: 带基线`)
    })
    expect(leaks).toEqual([])
  })

  for (const [name, def] of rulesWithBaseline) {
    test(`${def.baselineFile} 与 ${name} 的实际命中数完全相等`, async () => {
      const baseline = JSON.parse(
        readFileSync(join(RULES_DIR, def.baselineFile), 'utf8')
      ) as Record<string, number>
      const listed = Object.keys(baseline)

      expect(listed.filter((f) => !existsSync(join(FRONTEND_ROOT, f)))).toEqual([])
      expect(Object.entries(baseline).filter(([, n]) => !(Number.isInteger(n) && n > 0))).toEqual(
        []
      )

      const listedSet = new Set(listed)
      const others = listSourceFiles(join(FRONTEND_ROOT, 'src')).filter((f) => !listedSet.has(f))
      const ruleId = `mailagent/${name}`
      const eslint = new ESLint({
        cwd: FRONTEND_ROOT,
        cache: false,
        ruleFilter: ({ ruleId: id }) => id === ruleId
      })
      // 被 eslint 忽略的文件规则根本不会跑，留在基线里只会让上面的相等断言空转。
      const ignored: string[] = []
      for (const f of listed) if (await eslint.isPathIgnored(f)) ignored.push(f)
      expect(ignored).toEqual([])

      const results = await eslint.lintFiles([...listed, ...sample(others, SAMPLE_SIZE)])

      const mismatches = results.flatMap((r) =>
        r.messages
          .filter((m) => m.ruleId === ruleId)
          .map((m) => `${relative(FRONTEND_ROOT, r.filePath)}:${m.line} ${m.message}`)
      )
      expect(mismatches).toEqual([])
    }, 30_000)
  }
})
