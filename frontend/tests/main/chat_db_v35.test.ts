// CHAT_DB v35 — 会话的外部内容标记和记忆标记（阶段 4 契约 3.10）。
// 只在临时库上跑（AI_CHAT_DB_PATH 指向 mkdtemp 目录）；v34 库由测试自己构造，不碰正式库。
// 末尾一组钉住写压缩消息那一处（主进程 ai_gateway_lifecycle 的 appendCompactSummaryMessage）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  appendMessage,
  closeChatDb,
  createNewSession,
  getChatDb,
  getSession,
  listMessages,
  markSessionExternalContent,
  markSessionMemoryContext
} from '../../src/electron/main/chat_db'

const { appMock } = vi.hoisted(() => ({
  appMock: { isPackaged: false, getPath: (_k: string) => '/tmp' } as {
    isPackaged: boolean
    getPath: (key: string) => string
  }
}))
// lifecycle 顶层 import 了 electron 的这几个名字（写压缩消息那组用例动态 import 它）。
vi.mock('electron', () => ({
  app: appMock,
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  shell: {},
  Notification: class {
    static isSupported(): boolean {
      return false
    }
  }
}))

let tmpDir: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'chat-db-v35-'))
  process.env['AI_CHAT_DB_PATH'] = join(tmpDir, 'ai_chat.db')
  closeChatDb()
})

afterEach(() => {
  closeChatDb()
  delete process.env['AI_CHAT_DB_PATH']
  if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true })
})

const schemaVersion = (): number =>
  Number(
    (
      getChatDb().prepare("SELECT value FROM chat_db_meta WHERE key = 'schema_version'").get() as {
        value: string
      }
    ).value
  )

const sessionColumns = (): string[] =>
  (getChatDb().prepare('PRAGMA table_info(ai_chat_sessions)').all() as Array<{ name: string }>).map(
    (c) => c.name
  )

const marks = (
  sessionId: number
): { external_content_at: number | null; memory_context_at: number | null } =>
  getChatDb()
    .prepare('SELECT external_content_at, memory_context_at FROM ai_chat_sessions WHERE id = ?')
    .get(sessionId) as { external_content_at: number | null; memory_context_at: number | null }

function newSession(): number {
  return createNewSession({ anchorType: 'general', backendKind: 'ai-sdk' }).id
}

function addMessage(sessionId: number): void {
  appendMessage({ sessionId, role: 'user', content: 'hi', status: 'complete' })
}

/** 把当前库退回 v34 的样子：去掉两列、版本号写回 34。 */
function downgradeToV34(): void {
  const db = getChatDb()
  db.exec('ALTER TABLE ai_chat_sessions DROP COLUMN external_content_at')
  db.exec('ALTER TABLE ai_chat_sessions DROP COLUMN memory_context_at')
  db.prepare(
    "INSERT OR REPLACE INTO chat_db_meta (key, value) VALUES ('schema_version', '34')"
  ).run()
  expect(sessionColumns()).not.toContain('external_content_at')
  closeChatDb()
}

describe('CHAT_DB v35 — 迁移', () => {
  test('新库带两列，版本 35；新会话两列为空', () => {
    expect(schemaVersion()).toBe(35)
    expect(sessionColumns()).toEqual(
      expect.arrayContaining(['external_content_at', 'memory_context_at'])
    )
    const id = newSession()
    expect(marks(id)).toEqual({ external_content_at: null, memory_context_at: null })
  })

  test('v34 库升级：有消息的会话两列都回填，空会话两列留空', () => {
    const withMessages = newSession()
    addMessage(withMessages)
    const empty = newSession()
    downgradeToV34()

    const before = Date.now()
    expect(schemaVersion()).toBe(35)
    const filled = marks(withMessages)
    expect(filled.external_content_at).toBeGreaterThanOrEqual(before)
    expect(filled.memory_context_at).toBeGreaterThanOrEqual(before)
    expect(marks(empty)).toEqual({ external_content_at: null, memory_context_at: null })
  })

  test('只剩被替换掉的消息的会话也算有消息，照样回填', () => {
    const id = newSession()
    addMessage(id)
    getChatDb()
      .prepare('UPDATE ai_chat_messages SET superseded_at = 1 WHERE session_id = ?')
      .run(id)
    downgradeToV34()
    expect(marks(id).external_content_at).not.toBeNull()
    expect(marks(id).memory_context_at).not.toBeNull()
  })

  test('列已在、版本号还是 34：重跑不报错，已有的值不被回填覆盖，空的照样补上', () => {
    const id = newSession()
    addMessage(id)
    getChatDb()
      .prepare(
        'UPDATE ai_chat_sessions SET external_content_at = 123, memory_context_at = NULL WHERE id = ?'
      )
      .run(id)
    getChatDb()
      .prepare("INSERT OR REPLACE INTO chat_db_meta (key, value) VALUES ('schema_version', '34')")
      .run()
    closeChatDb()
    expect(() => schemaVersion()).not.toThrow()
    expect(schemaVersion()).toBe(35)
    expect(marks(id).external_content_at).toBe(123)
    expect(marks(id).memory_context_at).not.toBeNull()
  })

  test('已是 v35 的库重新打开不再回填：迁移之后才有消息的会话仍为空', () => {
    const id = newSession()
    addMessage(id)
    closeChatDb()
    expect(schemaVersion()).toBe(35)
    expect(marks(id)).toEqual({ external_content_at: null, memory_context_at: null })
  })
})

describe('CHAT_DB v35 — 两个写函数只写不清', () => {
  test('外部内容标记：第一次写入当前时刻，之后不覆盖，不碰记忆列', () => {
    const id = newSession()
    const before = Date.now()
    markSessionExternalContent(id)
    const first = marks(id).external_content_at
    expect(first).toBeGreaterThanOrEqual(before)
    expect(marks(id).memory_context_at).toBeNull()

    getChatDb().prepare('UPDATE ai_chat_sessions SET external_content_at = 5 WHERE id = ?').run(id)
    markSessionExternalContent(id)
    expect(marks(id).external_content_at).toBe(5)
  })

  test('记忆标记：第一次写入当前时刻，之后不覆盖，不碰外部内容列', () => {
    const id = newSession()
    markSessionMemoryContext(id)
    expect(marks(id).memory_context_at).not.toBeNull()
    expect(marks(id).external_content_at).toBeNull()

    getChatDb().prepare('UPDATE ai_chat_sessions SET memory_context_at = 7 WHERE id = ?').run(id)
    markSessionMemoryContext(id)
    expect(marks(id).memory_context_at).toBe(7)
  })

  test('写标记不动 updated_at', () => {
    const id = newSession()
    getChatDb().prepare('UPDATE ai_chat_sessions SET updated_at = 1000 WHERE id = ?').run(id)
    markSessionExternalContent(id)
    markSessionMemoryContext(id)
    expect(getSession(id)!.updated_at).toBe(1000)
    expect(marks(id).external_content_at).not.toBeNull()
    expect(marks(id).memory_context_at).not.toBeNull()
  })

  test('会话不存在时不报错，也不新建行', () => {
    expect(() => markSessionExternalContent(999_999)).not.toThrow()
    expect(() => markSessionMemoryContext(999_999)).not.toThrow()
    expect(getSession(999_999)).toBeNull()
  })
})

describe('CHAT_DB v35 — 写压缩消息时写外部内容标记', () => {
  const compactInput = (sessionId: number) => ({
    sessionId,
    summary: '之前聊过的内容',
    metadata: {
      kind: 'compact' as const,
      version: 1 as const,
      compactedThroughMessageId: 1,
      firstKeptMessageId: 2,
      tokensBefore: null,
      estimatedTokensAfter: null,
      model: 'test-model',
      reason: 'manual' as const,
      valid: true,
      createdAt: 1
    },
    uiMessageJson: JSON.stringify({ id: 'compact-1', role: 'system', parts: [] })
  })

  test('写入摘要消息，会话的外部内容标记已写，记忆标记不动', async () => {
    const { appendCompactSummaryMessage } =
      await import('../../src/electron/main/ai_gateway_lifecycle')
    const id = newSession()
    appendCompactSummaryMessage(compactInput(id))
    expect(listMessages(id).map((m) => m.role)).toEqual(['system'])
    expect(marks(id).external_content_at).not.toBeNull()
    expect(marks(id).memory_context_at).toBeNull()
  })

  test('标记写不进去时整次写入失败，不留下没有标记的摘要', async () => {
    const { appendCompactSummaryMessage } =
      await import('../../src/electron/main/ai_gateway_lifecycle')
    const id = newSession()
    getChatDb().exec('ALTER TABLE ai_chat_sessions DROP COLUMN external_content_at')
    expect(() => appendCompactSummaryMessage(compactInput(id))).toThrow()
    expect(listMessages(id)).toEqual([])
  })
})
