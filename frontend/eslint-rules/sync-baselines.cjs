#!/usr/bin/env node
// 按实际命中数重写 eslint-rules/*-baseline.json。
//
//   node eslint-rules/sync-baselines.cjs            重写全部基线
//   node eslint-rules/sync-baselines.cjs --check    只比对，不写；有出入时退出码 1
//   node eslint-rules/sync-baselines.cjs <规则名>…  只处理这几条规则（不带 mailagent/ 前缀）
//
// 基线只许降不许升：正常流程是修掉违例后手工把对应文件的计数减 1。这个脚本给两种场景用：
// 一批修复之后整体收紧；两个分支各自改动后合并，需要按合并后的代码重算。
// 重写之后务必看一眼 diff —— 有文件的计数变大，说明新代码带进了违例，应该去修代码而不是提交基线。

const fs = require('node:fs')
const path = require('node:path')

// 必须在加载规则之前设置：lib/baseline.cjs 据此把基线当作空的，让每一处命中都报出来。
process.env.MAILAGENT_BASELINE_COUNT_ALL = '1'

const { ESLint } = require('eslint')
const plugin = require('./index.cjs')

const FRONTEND_ROOT = path.resolve(__dirname, '..')

/** 规则名 → { 基线文件: 计入它的 messageId 列表（null 表示全部） }。 */
function baselinesOf(rule) {
  if (rule.baselineFiles) return rule.baselineFiles
  return rule.baselineFile ? { [rule.baselineFile]: null } : {}
}

async function main() {
  const args = process.argv.slice(2)
  const check = args.includes('--check')
  const only = args.filter((arg) => !arg.startsWith('--'))

  const targets = Object.entries(plugin.rules)
    .filter(([name]) => only.length === 0 || only.includes(name))
    .map(([name, rule]) => ({ id: `mailagent/${name}`, files: baselinesOf(rule) }))
    .filter((target) => Object.keys(target.files).length > 0)
  if (targets.length === 0) {
    console.error('没有匹配到带基线的规则。')
    process.exit(2)
  }
  const ids = new Set(targets.map((target) => target.id))

  const eslint = new ESLint({
    cwd: FRONTEND_ROOT,
    cache: false,
    ruleFilter: ({ ruleId }) => ids.has(ruleId)
  })
  const results = await eslint.lintFiles(['.'])

  let drift = 0
  for (const target of targets) {
    for (const [baselineFile, messageIds] of Object.entries(target.files)) {
      const counts = {}
      for (const result of results) {
        const hits = result.messages.filter(
          (m) => m.ruleId === target.id && (messageIds === null || messageIds.includes(m.messageId))
        ).length
        if (hits === 0) continue
        counts[path.relative(FRONTEND_ROOT, result.filePath).split(path.sep).join('/')] = hits
      }
      const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))
      const next = `${JSON.stringify(sorted, null, 2)}\n`
      const file = path.join(__dirname, baselineFile)
      const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
      const total = Object.values(sorted).reduce((sum, n) => sum + n, 0)
      const changed = prev !== next
      if (changed) drift += 1
      if (changed && !check) fs.writeFileSync(file, next)
      const status = !changed ? '一致' : check ? '有出入' : '已重写'
      console.log(
        `${baselineFile}: ${total} 处 / ${Object.keys(sorted).length} 个文件（${target.id}，${status}）`
      )
    }
  }
  if (check && drift > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(2)
})
