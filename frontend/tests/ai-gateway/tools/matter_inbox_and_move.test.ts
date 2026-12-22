// 收集箱和移动任务：没有归属的任务不带 public_id 就进收集箱；move 把任务挪到别的事项。
import { describe, expect, test } from 'vitest'

import {
  createMatterReadTools,
  createMatterWriteTools
} from '../../../src/ai-gateway/tools/matters'
import { matterFindSchema, matterItemMutateSchema } from '../../../src/ai-gateway/tools/schemas'
import { ApprovalGuard } from '../../../src/ai-gateway/security/approval'
import { mockDomain, okEnvelope, runTool } from './_helpers'

const INBOX = {
  matter: { public_id: 'MAT-0009', version: 4, title: 'Inbox', builtin: 'inbox' },
  open_item_count: 2
}

async function runItemMutate(
  input: unknown
): Promise<{ result: unknown; calls: Array<{ path: string; body: Record<string, unknown> }> }> {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  const domain = mockDomain((url, body) => {
    const path = new URL(url).pathname
    calls.push({ path, body: body === undefined ? {} : JSON.parse(body) })
    return okEnvelope(path.endsWith('/matters/inbox') ? INBOX : { ok: true })
  })
  const tool = createMatterWriteTools(domain, [], new ApprovalGuard()).matter_item_mutate as {
    needsApproval: (i: unknown, o: unknown) => unknown
    execute: (i: unknown, o: unknown) => Promise<unknown>
  }
  const parsed = matterItemMutateSchema.parse(input)
  await tool.needsApproval(parsed, { toolCallId: 'tc-1', messages: [] })
  const result = await tool.execute(parsed, { toolCallId: 'tc-1', messages: [] })
  return { result, calls }
}

describe('matter_item_mutate — 收集箱', () => {
  test('create 不带 public_id：先取收集箱，再用它的编号和版本建一条行动项', async () => {
    const { calls } = await runItemMutate({ operation: 'create', item: { title: '交房租' } })
    expect(calls.map((call) => call.path)).toEqual([
      expect.stringMatching(/\/matters\/inbox$/),
      expect.stringMatching(/\/matters\/MAT-0009\/items$/)
    ])
    expect(calls[1].body).toMatchObject({
      kind: 'action',
      title: '交房租',
      mutation: { expected_version: 4 }
    })
  })

  test('写了 public_id 就直接进那个事项，不碰收集箱', async () => {
    const { calls } = await runItemMutate({
      operation: 'create',
      public_id: 'MAT-0001',
      expected_version: 3,
      item: { kind: 'action', title: '交房租' }
    })
    expect(calls.map((call) => call.path)).toEqual([
      expect.stringMatching(/\/matters\/MAT-0001\/items$/)
    ])
  })

  test.each([
    ['收集箱只收行动项', { operation: 'create', item: { kind: 'note', title: 'x' } }],
    ['更新必须说是哪个事项', { operation: 'update', item_id: 1, patch: { title: 'x' } }],
    [
      '写了事项就要带版本',
      { operation: 'create', public_id: 'MAT-0001', item: { kind: 'action', title: 'x' } }
    ],
    [
      '移动必须写目标',
      { operation: 'move', public_id: 'MAT-0001', expected_version: 3, item_ids: [1] }
    ],
    [
      '移动必须写任务',
      { operation: 'move', public_id: 'MAT-0001', expected_version: 3, target_public_id: 'inbox' }
    ]
  ])('%s', (_name, input) => {
    expect(matterItemMutateSchema.safeParse(input).success).toBe(false)
  })
})

describe('matter_item_mutate — move', () => {
  test.each([
    ['MAT-0002', 'MAT-0002'],
    ['inbox', null]
  ])('目标 %s 发成 %s', async (target, sent) => {
    const { calls } = await runItemMutate({
      operation: 'move',
      public_id: 'MAT-0001',
      expected_version: 3,
      item_ids: [5, 6],
      target_public_id: target
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toMatch(/\/matters\/MAT-0001\/items\/move$/)
    expect(calls[0].body).toMatchObject({
      item_ids: [5, 6],
      target_public_id: sent,
      mutation: { expected_version: 3 }
    })
  })
})

describe('matter_find — 收集箱单独标出来', () => {
  test.each([
    [INBOX, { builtin: 'inbox', public_id: 'MAT-0009', version: 4, open_item_count: 2 }],
    [null, null]
  ])('inbox=%j', async (inbox, expected) => {
    const tools = createMatterReadTools(mockDomain(() => okEnvelope({ items: [], inbox })))
    const out = (await runTool(tools.matter_find, matterFindSchema.parse({}))) as {
      count: number
      inbox: unknown
    }
    expect(out).toMatchObject({ count: 0 })
    expect(out.inbox).toEqual(expected)
  })
})
