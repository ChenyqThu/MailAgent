#!/usr/bin/env node
// `frontend/tests/` 的类型闸（零容忍模式：有任何 TypeScript 错误即退出码 1）。
//   用法: pnpm typecheck:tests
//
// ── 为什么需要这个闸 ────────────────────────────────────────────────────────
// `tsconfig.web.json` 只 include `src/**`，vitest 又用 esbuild 抹掉类型照跑 ⇒ 测试里的
// DTO fixture 缺字段、公共函数签名改了调用点没跟上，**都不会红**，而且测试会绿着装作没事：
//   · 2026-08-18 排序批：第二参 `ReadonlySet`→`readonly string[]` 后测试仍传 `new Set()`，
//     comparator 出 NaN ⇒ 排序完全没生效，两道闸全绿；
//   · 2026-08-20 gender 批：`ContactRowDto` 加字段，7 个 fixture 缺，零告警。
//
// 🔴 严禁改成 `tsc -b`（build 模式会 emit，曾往 src 写进 1518 个文件并覆盖 tracked 文件）。

import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

if (process.argv.includes('--update')) {
  console.error(
    '[typecheck:tests] ✗ `--update` 已退役：typecheck:tests 现已切换为零容忍模式，不再维护 typecheck-baseline.json，请直接修复类型错误。'
  )
  process.exit(1)
}

/** 跑 tsc 拿结果。
 *  🔴 不用 `node_modules/.bin/tsc`：那是 POSIX shell shim，Windows 上 spawnSync
 *  直接 ENOENT（v2.17.0 首跑 Win CI 实证）。用 node 跑 typescript 包的 JS 入口。
 *  🔴 显式抬堆：本程序（tests/ + src/shared + src/electron + src/web）实测峰值 2.67 GB，
 *  而 node 的老生代默认上限**随可用内存变**——开发机足够，GitHub runner 上是 ~2 GB，于是
 *  只在 CI 里 OOM（v3.0.0 发版当天实证：mark-compact 反复失效后 FATAL）。写死在这里而不是
 *  workflow 的 env，是因为 OOM 属于这个程序自身的规模事实，换 CI、换本地机器都得带着。 */
function runTsc() {
  const tscJs = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  try {
    const stdout = execFileSync(
      process.execPath,
      ['--max-old-space-size=4096', tscJs, '--noEmit', '-p', 'tsconfig.tests.json'],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    return { ok: true, output: stdout ?? '' }
  } catch (error) {
    if (typeof error.stdout !== 'string') throw error
    return { ok: false, output: error.stdout + (error.stderr ?? '') }
  }
}

const { ok, output } = runTsc()
const trimmed = output.trim()

if (!ok || trimmed !== '') {
  console.error('[typecheck:tests] ✗ 测试目录存在类型错误（零容忍模式）：\n')
  if (trimmed !== '') console.error(trimmed)
  process.exit(1)
}

console.log('[typecheck:tests] ✓ 零错误通过（零容忍模式）')
