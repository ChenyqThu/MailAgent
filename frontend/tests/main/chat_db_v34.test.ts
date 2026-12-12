// CHAT_DB v34 — 重新生成 / 编辑提问替换掉的消息软标记（ai_chat_messages.superseded_at）。
// 只在临时库上跑（AI_CHAT_DB_PATH 指向 mkdtemp 目录）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  appendMessage,
  closeChatDb,
  createNewSession,
  findUserMessageRowIdByUiId,
  getChatDb,
  listAllSessions,
  listLastNMessages,
  listMessages
} from '../../src/electron/main/chat_db'

const { appMock } = vi.hoisted(() => ({
  appMock: { isPackaged: false, getPath: (_k: string) => '/tmp' } as {
    isPackaged: boolean
    getPath: (key: string) => string
  }
}))
vi.mock('electron', () => ({ app: appMock }))

let tmpDir: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'chat-db-v34-'))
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

const hasSupersededColumn = (): boolean =>
  (
    getChatDb().prepare('PRAGMA table_info(ai_chat_messages)').all() as Array<{ name: string }>
  ).some((c) => c.name === 'superseded_at')

function seedTurn(): { sessionId: number; userId: number; oldId: number; newId: number } {
  const { id: sessionId } = createNewSession({ anchorType: 'general', backendKind: 'ai-sdk' })
  const row = (role: 'user' | 'assistant', uiId: string): number =>
    appendMessage({
      sessionId,
      role,
      content: uiId,
      status: 'complete',
      uiMessageJson: JSON.stringify({ id: uiId, role, parts: [] })
    }).id
  return {
    sessionId,
    userId: row('user', 'u-1'),
    oldId: row('assistant', 'a-old'),
    newId: row('assistant', 'a-new')
  }
}

describe('CHAT_DB v34 — superseded_at', () => {
  test('新库带 superseded_at，版本 34', () => {
    expect(schemaVersion()).toBe(34)
    expect(hasSupersededColumn()).toBe(true)
  })

  test('v33 库升级加上这一列，已有消息都还在对话里', () => {
    const { sessionId } = seedTurn()
    getChatDb().exec('ALTER TABLE ai_chat_messages DROP COLUMN superseded_at')
    getChatDb()
      .prepare("INSERT OR REPLACE INTO chat_db_meta (key, value) VALUES ('schema_version', '33')")
      .run()
    closeChatDb()
    expect(schemaVersion()).toBe(34)
    expect(hasSupersededColumn()).toBe(true)
    expect(listMessages(sessionId)).toHaveLength(3)
  })

  test('列已在、版本号还是 33（写完列没写版本就崩了）→ 重跑不报错', () => {
    getChatDb()
      .prepare("INSERT OR REPLACE INTO chat_db_meta (key, value) VALUES ('schema_version', '33')")
      .run()
    closeChatDb()
    expect(() => schemaVersion()).not.toThrow()
    expect(schemaVersion()).toBe(34)
  })

  test('重新加载对话不再显示被替换的旧回复；撤销翻回来后又显示', () => {
    const { sessionId, userId, oldId, newId } = seedTurn()
    const mark = (id: number, at: number | null): void => {
      getChatDb().prepare('UPDATE ai_chat_messages SET superseded_at = ? WHERE id = ?').run(at, id)
    }
    mark(oldId, Date.now())
    expect(listMessages(sessionId).map((m) => m.id)).toEqual([userId, newId])
    expect(listLastNMessages(sessionId, 10).map((m) => m.id)).toEqual([userId, newId])

    mark(oldId, null)
    mark(newId, Date.now())
    expect(listMessages(sessionId).map((m) => m.id)).toEqual([userId, oldId])
  })

  test('会话列表的计数和首个提问不算被替换的消息', () => {
    const { sessionId, userId, oldId } = seedTurn()
    const mark = (id: number): void => {
      getChatDb()
        .prepare('UPDATE ai_chat_messages SET superseded_at = ? WHERE id = ?')
        .run(Date.now(), id)
    }
    mark(oldId)
    const row = (): { message_count: number; first_user_message: string | null } =>
      listAllSessions({ origin: 'all' }).find((s) => s.id === sessionId) as unknown as {
        message_count: number
        first_user_message: string | null
      }
    expect(row().message_count).toBe(2)
    // 编辑第一个提问：原来的提问被标掉，新提问成为列表里显示的那一句。
    mark(userId)
    appendMessage({
      sessionId,
      role: 'user',
      content: 'u-2',
      status: 'complete',
      uiMessageJson: JSON.stringify({ id: 'u-2', role: 'user', parts: [] })
    })
    expect(row().first_user_message).toBe('u-2')
    expect(row().message_count).toBe(2)
  })

  test('重新加载过的对话里消息 id 是行 id：按行 id 也能认出已落库的提问，重新生成不再重复写一条', () => {
    const { sessionId, userId } = seedTurn()
    expect(findUserMessageRowIdByUiId(sessionId, 'u-1')).toBe(userId)
    expect(findUserMessageRowIdByUiId(sessionId, String(userId))).toBe(userId)
    expect(findUserMessageRowIdByUiId(sessionId, 'nope')).toBeNull()
  })
})
