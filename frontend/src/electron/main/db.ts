// better-sqlite3 singleton. Sprint 0 = open with WAL + busy_timeout; Sprint 1
// IPC handlers (email.list / .get / .body / .search / attachment.list) consume
// this. Path resolution per ARCHITECTURE.md §5:
//   1. env SYNC_STORE_DB_PATH (matches the backend's pydantic Config)
//   2. user override from settings.json (`dbPath`) — Sprint 8 wire-through
//   3. DATA_ROOT/data/sync_store.db (default)
// 1 和 2 只认文件：指向文件夹或不存在的路径时当作没有设置。
// We never open the file write-mode from the renderer — schema is mail-sync
// territory (REVIEW-LOG C-05); frontend reads only, and writes go via the
// `mailagent` CLI subprocess.

import Database from 'better-sqlite3'
import { app } from 'electron'
import { existsSync, readFileSync, statSync } from 'fs'
import { homedir } from 'os'
import { join, resolve } from 'path'

import type { DbLocation } from '@shared/api/types'

import { isSafeUserPath } from './lib/path-guard'

let _db: Database.Database | null = null

/**
 * Read the user's `dbPath` override from `<userData>/settings.json`. Returns
 * the validated absolute path or null on any failure — Sprint 7 review
 * MEDIUM #1 fix: the IPC sanitizer was dead code without this wire.
 *
 * Defense-in-depth: even though `handlers/settings.ts:sanitize()` already
 * runs `isSafeUserPath()` on write, we re-validate on read so a settings
 * file that was tampered with out-of-band (manual edit, sync conflict
 * roll-back) cannot smuggle a traversal through.
 */
export function settingsDbPathOverride(): string | null {
  try {
    const SETTINGS_FILE = join(app.getPath('userData'), 'settings.json')
    if (!existsSync(SETTINGS_FILE)) return null
    const raw = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')) as { dbPath?: unknown }
    if (typeof raw.dbPath !== 'string') return null
    if (!isSafeUserPath(raw.dbPath)) return null
    return raw.dbPath
  } catch {
    return null
  }
}

/**
 * Packaging P1-3/§3.4 — 统一可写数据根目录 `DATA_ROOT`。打包模式下所有可写
 * 数据 (sync_store.db / attachments / logs / .env) 归集到一个根, 与 bundle
 * 内只读资源分离。解析优先级:
 *   1. env `MAILAGENT_DATA_ROOT` (显式覆盖, dev/packaged 通用)
 *   2. packaged 模式 = `<userData>` (~/Library/Application Support/MailAgent)
 *   3. dev 模式 = `~/Documents/MailAgent` (现有项目根布局, 零变更)
 *
 * 注意: 与 `resolveDbPath()` 的 db/attachments `DATA_ROOT/data/` 同级硬约束
 * 配套 (见 attachment.ts `dirname(dirname(resolveDbPath()))` 倒推)。db 默认值
 * = `DATA_ROOT/data/sync_store.db`, 保持层级不变, 前端推算逻辑零改动。
 */
export function resolveDataRoot(): string {
  const fromEnv = process.env['MAILAGENT_DATA_ROOT']
  if (fromEnv && fromEnv.length > 0) return fromEnv
  if (isPackaged()) {
    try {
      return app.getPath('userData')
    } catch {
      // app.getPath('userData') 在 app.whenReady 前会抛 —— 而 bootstrapDotenv() 是
      // index.ts 模块级调用(早于 whenReady), 必然命中这条。
      // 🔴 dogfood-2: 绝不能 fall through 到 ~/Documents —— 后续 existsSync(~/Documents/
      // MailAgent/.env) 会在打包 app 启动早期触发 macOS「文稿」TCC 授权框(用户反复反馈)。
      // 改用确定性推算的 userData 路径(= app.getPath('userData') 的实际值, name 由
      // package.json `mailagent-frontend` 决定; 见 userData 目录), 完全不碰 ~/Documents。
      return join(homedir(), 'Library', 'Application Support', 'mailagent-frontend')
    }
  }
  return join(homedir(), 'Documents', 'MailAgent')
}

/** `app.isPackaged` 的安全读取 — 单测里 mock 的 `app` 可能不带该字段,
 *  缺失时按 dev (false) 处理, 保证 dev 行为零变更。 */
function isPackaged(): boolean {
  try {
    return app.isPackaged === true
  } catch {
    return false
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** 转成绝对路径：后台的工作目录和主进程不同，相对路径会指到另一个文件。 */
function envDbPath(): string | null {
  const fromEnv = process.env['SYNC_STORE_DB_PATH']
  return fromEnv && isFile(fromEnv) ? resolve(fromEnv) : null
}

function defaultDbPath(): string {
  return join(resolveDataRoot(), 'data', 'sync_store.db')
}

/** 这次启动采用的自定义位置。getDb() 的连接一直开着，后台却可能中途重启并重新取路径；
 *  只在启动时定一次，两边才始终是同一个文件。undefined = 还没定。 */
let _activeOverride: string | null | undefined

function activeDbOverride(): string | null {
  if (_activeOverride !== undefined) return _activeOverride
  try {
    app.getPath('userData')
  } catch {
    return null // app 还没就绪，设置读不到，先不定。
  }
  const configured = settingsDbPathOverride()
  _activeOverride = configured !== null && isFile(configured) ? configured : null
  return _activeOverride
}

export function resolveDbPath(): string {
  return envDbPath() ?? activeDbOverride() ?? defaultDbPath()
}

/** 设置页和启动提示用：现在用哪个文件、为什么、下次打开会用哪个。只读磁盘，不改任何文件。 */
export function describeDbLocation(): DbLocation {
  const path = resolveDbPath()
  const fromEnv = envDbPath()
  const defaultPath = defaultDbPath()
  const configured = settingsDbPathOverride()
  const problem =
    configured === null || isFile(configured) ? null : existsSync(configured) ? 'folder' : 'missing'
  return {
    path,
    source: fromEnv !== null ? 'env' : activeDbOverride() !== null ? 'settings' : 'default',
    exists: isFile(path),
    nextPath: fromEnv ?? (configured !== null && problem === null ? configured : defaultPath),
    defaultPath,
    defaultExists: isFile(defaultPath),
    override: configured === null ? null : { path: configured, problem }
  }
}

export function getDb(): Database.Database {
  if (_db) return _db
  const path = resolveDbPath()
  if (!existsSync(path)) {
    throw new Error(
      `sync_store.db not found at ${path}. Set SYNC_STORE_DB_PATH or run mail-sync first.`
    )
  }
  _db = new Database(path, { readonly: true, fileMustExist: true })
  _db.pragma('journal_mode = WAL')
  // Sprint 16 perf — main 线程被锁阻塞 2s 是不可接受 (Electron single thread,
  // UI 会卡死). 500ms 已经够 SQLite WAL writer 完成一次正常事务 (~10ms typical);
  // 真锁住超过 500ms 则报错让上层 retry, 不应该让 IPC 调用挂死.
  _db.pragma('busy_timeout = 500')
  return _db
}

export function closeDb(): void {
  if (_db) {
    _db.close()
    _db = null
  }
}
