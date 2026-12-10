// 自定义 Agent「什么时候动」的表单规则（纯函数）。界面行为见
// tests/components/CustomAgentSettingsForm.test.tsx。
import { describe, expect, test } from 'vitest'

import type { CustomAgentTriggerV2Entry, ReportAgentConfig } from '@shared/api/types'
import {
  addTrigger,
  chooseMode,
  editTrigger,
  readTriggerForm,
  removeTrigger,
  sameTriggers,
  setTriggerEnabled,
  triggerEntries,
  triggerError,
  triggerPayload,
  turnedOffCount,
  turnOffTriggers,
  undoTurnOff,
  updateDraft,
  whenMode,
  type TriggerForm
} from '../../src/shared/components/agents/settings/customTriggerForm'

const email = (id: string, enabled = true): CustomAgentTriggerV2Entry => ({
  id,
  enabled,
  kind: 'email_filter',
  sender_pattern: id
})
const cron = (id: string, enabled = true): CustomAgentTriggerV2Entry => ({
  id,
  enabled,
  kind: 'cron',
  cron: '0 9 * * *',
  timezone: 'UTC'
})
const read = (...triggers: CustomAgentTriggerV2Entry[]): TriggerForm =>
  readTriggerForm({ v: 2, triggers } as ReportAgentConfig['trigger'])

describe('读进来', () => {
  test('停在第一条已启用的条目上；全部停用就是「不定时」', () => {
    expect(read(email('a', false), cron('b')).editing?.index).toBe(1)
    const off = read(email('a', false))
    expect(off.editing).toBeNull()
    expect(whenMode(off)).toBe('manual')
  })

  test('没改过的条目原样写回，后端多给的字段不丢', () => {
    const entry: CustomAgentTriggerV2Entry = Object.assign(email('a'), { future_field: 1 })
    expect(triggerPayload(read(entry), true)).toEqual({ v: 2, triggers: [entry] })
  })
})

describe('选「不定时」', () => {
  test('停用全部、可以撤销；没填的新条目不留下', () => {
    const adding = addTrigger(read(email('a'), cron('b', false)))
    const off = turnOffTriggers(adding)
    expect(off.entries).toEqual([email('a', false), cron('b', false)])
    expect(turnedOffCount(off)).toBe(1)
    expect(undoTurnOff(off)).toEqual(adding)
  })

  test('正在编辑且填好的改动一起留下', () => {
    const off = turnOffTriggers(updateDraft(read(email('a')), { senderPattern: 'new' }))
    expect(off.entries).toEqual([{ ...email('a', false), sender_pattern: 'new' }])
  })

  test('选了「按时间」又改主意：没动过的默认排程不留下', () => {
    expect(turnOffTriggers(chooseMode(read(), 'timed')).entries).toEqual([])
  })

  test('切回来启用已有的同类条目，没有同类才新建', () => {
    const off = turnOffTriggers(read(email('a'), cron('b')))
    const timed = chooseMode(off, 'timed')
    expect(timed.editing?.index).toBe(1)
    expect(triggerEntries(timed)).toEqual([email('a', false), cron('b')])
    const added = chooseMode(read(email('a', false)), 'timed')
    expect(added.entries).toHaveLength(2)
    expect(added.editing).toMatchObject({ index: 1, fresh: true })
  })
})

describe('换编辑目标和删除', () => {
  const editing = updateDraft(read(email('a', false), email('b'), email('c')), {
    senderPattern: 'new'
  })

  test('换条目前把改动写回', () => {
    expect(editTrigger(editing, 2).entries[1]).toEqual({ ...email('b'), sender_pattern: 'new' })
  })

  test.each([
    [0, 0],
    [2, 1]
  ])('删第 %i 条，仍在编辑原来那条', (removed, index) => {
    const next = removeTrigger(editing, removed)
    expect(next.editing?.index).toBe(index)
    expect(triggerEntries(next)[index]).toEqual({ ...email('b'), sender_pattern: 'new' })
  })

  test('删正在编辑的那条就收起编辑器', () => {
    expect(removeTrigger(editing, 1).editing).toBeNull()
  })
})

describe('校验与保存格式', () => {
  test('空的邮件条件、越界的提前时间都拦下', () => {
    expect(triggerError(addTrigger(read()))?.field).toBe('emailPredicate')
    const before = addTrigger(read(), 'calendar_before_start')
    expect(triggerError(before)).toBeNull()
    expect(triggerError(updateDraft(before, { leadAmount: 31 }))?.field).toBe('calendarLead')
  })

  test('单条格式：启用的写 v1，停用的写 null；多于一条时一律写多条格式', () => {
    const one = readTriggerForm({ v: 1, kind: 'email_filter', sender_pattern: 'a' })
    expect(triggerPayload(one, false)).toEqual({ v: 1, kind: 'email_filter', sender_pattern: 'a' })
    expect(triggerPayload(turnOffTriggers(one), false)).toBeNull()
    expect(triggerPayload(read(email('a'), email('b')), false)).toMatchObject({ v: 2 })
  })

  test('改了又改回去，算没改过', () => {
    const form = read(email('a'))
    expect(sameTriggers(updateDraft(form, { senderPattern: 'x' }), form)).toBe(false)
    expect(sameTriggers(setTriggerEnabled(setTriggerEnabled(form, 0, false), 0, true), form)).toBe(
      true
    )
  })
})
