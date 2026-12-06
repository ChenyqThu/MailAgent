#!/usr/bin/env node
// 可执行打包前自检脚本（替代原 .claude/agents/packaging-preflight.md subagent prose）。
// 用法:
//   node scripts/packaging-preflight.mjs --check-repo   # 纯静态仓库不变量检查（不要求已构建 .app / ABI）
//   node scripts/packaging-preflight.mjs                # 完整 Mac 打包前自检

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FRONTEND_DIR = resolve(__dirname, '..')
const REPO_ROOT = resolve(FRONTEND_DIR, '..')
const repoOnly = process.argv.includes('--check-repo')

const failures = []
const warnings = []

function pass(label, detail = '') {
  console.log(`✓ ${label}${detail ? ` — ${detail}` : ''}`)
}

function fail(label, fix) {
  failures.push({ label, fix })
  console.error(`✗ ${label}\n  修复: ${fix}`)
}

function warn(label, detail) {
  warnings.push({ label, detail })
  console.warn(`! ${label} — ${detail}`)
}

// 1. package.json 不变量 + 版本 vs git tag
const pkg = JSON.parse(readFileSync(join(FRONTEND_DIR, 'package.json'), 'utf8'))
if (pkg.name === 'mailagent-frontend') {
  pass('frontend/package.json name', pkg.name)
} else {
  fail('frontend/package.json name 漂移', `必须保持 "mailagent-frontend"（当前 ${pkg.name}）`)
}

try {
  const tags = execFileSync('git', ['tag', '--sort=-v:refname'], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const latestTag = tags[0] ?? '(none)'
  if (latestTag === `v${pkg.version}`) {
    warn('版本号与最新 git tag 相同', `version=${pkg.version}, latestTag=${latestTag}（发新 release 前需 bump）`)
  } else {
    pass('版本号校验', `package.json=${pkg.version}, latestTag=${latestTag}`)
  }
} catch {
  warn('git tag 检查跳过', '无法读取 git tag')
}

// 2. DB_VERSION 两侧一致
const syncStorePy = readFileSync(join(REPO_ROOT, 'src', 'mail', 'sync_store.py'), 'utf8')
const backendLifeTs = readFileSync(
  join(FRONTEND_DIR, 'src', 'electron', 'main', 'backend_lifecycle.ts'),
  'utf8'
)
const pyVer = syncStorePy.match(/^\s*DB_VERSION\s*=\s*(\d+)/m)?.[1]
const tsVer = backendLifeTs.match(/EXPECTED_DB_VERSION\s*=\s*(\d+)/)?.[1]
if (pyVer && tsVer && pyVer === tsVer) {
  pass('DB_VERSION 一致性', `Python=${pyVer}, TS=${tsVer}`)
} else {
  fail(
    'DB_VERSION 不一致',
    `Python=${pyVer ?? '?'} vs TS=${tsVer ?? '?'} — 同步 backend_lifecycle.ts 的 EXPECTED_DB_VERSION`
  )
}

if (!repoOnly) {
  // 3. 嵌入式 CPython runtime
  const pyBin = join(FRONTEND_DIR, 'resources', 'python', 'bin', 'python3.11')
  if (existsSync(pyBin)) {
    pass('嵌入式 CPython runtime', pyBin)
  } else {
    fail('缺少嵌入式 CPython runtime', 'cd frontend && bash scripts/build-python-venv.sh arm64')
  }

  // 4. out/web SPA 产物
  const webIndex = join(FRONTEND_DIR, 'out', 'web', 'index.html')
  if (existsSync(webIndex)) {
    pass('out/web SPA 产物', webIndex)
  } else {
    fail('缺少 out/web SPA 产物（远程 /app 会 404）', 'cd frontend && pnpm build:web')
  }

  // 5. better_sqlite3.node Electron ABI (process.dlopen 双向校验)
  const require = createRequire(import.meta.url)
  let nativeNode = ''
  try {
    const pkgDir = dirname(require.resolve('better-sqlite3/package.json', { paths: [FRONTEND_DIR] }))
    nativeNode = join(pkgDir, 'build', 'Release', 'better_sqlite3.node')
  } catch {
    nativeNode = ''
  }
  if (!nativeNode || !existsSync(nativeNode)) {
    fail('找不到 better_sqlite3.node', 'cd frontend && pnpm rebuild:electron')
  } else {
    let loadedInNode = false
    try {
      execFileSync(process.execPath, ['-e', `process.dlopen({exports:{}}, ${JSON.stringify(nativeNode)})`], {
        stdio: 'ignore'
      })
      loadedInNode = true
    } catch {
      loadedInNode = false
    }
    const electronBin = join(FRONTEND_DIR, 'node_modules', '.bin', 'electron')
    let loadedInElectron = false
    if (existsSync(electronBin)) {
      try {
        execFileSync(
          electronBin,
          ['-e', `process.dlopen({exports:{}}, ${JSON.stringify(nativeNode)})`],
          { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' }
        )
        loadedInElectron = true
      } catch {
        loadedInElectron = false
      }
    }
    if (loadedInElectron && !loadedInNode) {
      pass('better_sqlite3.node Electron ABI', 'Electron dlopen OK & Node dlopen rejected')
    } else {
      fail(
        `better_sqlite3.node ABI 不匹配 (electron=${loadedInElectron}, node=${loadedInNode})`,
        'cd frontend && pnpm rebuild:electron'
      )
    }
  }

  // 6. 钥匙串 Developer ID 证书可达性
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
        encoding: 'utf8'
      })
      if (out.includes('Developer ID Application:')) {
        pass('Developer ID Application 签名证书可达')
      } else {
        fail(
          '未在钥匙串找到 Developer ID Application 证书（可能处于隔离沙箱，会回落 ad-hoc 并失效 TCC）',
          '请在非沙箱本机环境执行打包，或确认钥匙串含 Developer ID Application 证书'
        )
      }
    } catch {
      warn('security find-identity 执行失败', '跳过证书检查')
    }
  }
}

if (failures.length > 0) {
  console.error(`\npackaging-preflight: 失败 ${failures.length} 项。`)
  process.exit(1)
}
console.log(`\npackaging-preflight: 通过 (${warnings.length} 条提醒)。`)
