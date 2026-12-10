// 批量选择：区间随末端伸缩，看不见的邮件不留在选择里。

import { beforeEach, describe, expect, test, vi } from 'vitest'

import { useBatch } from '@shared/state/batch'

const LIST = [50, 40, 30, 20, 10]
const selected = (): number[] => [...useBatch.getState().selectedIds].sort((a, b) => b - a)

beforeEach(() => useBatch.getState().exit())

describe('selectRange', () => {
  test('往下、往上都能选，起点不变时末端往回缩会取消缩出去的', () => {
    const { selectRange } = useBatch.getState()
    selectRange(40, 10, LIST)
    expect(selected()).toEqual([40, 30, 20, 10])
    selectRange(40, 30, LIST)
    expect(selected()).toEqual([40, 30])
    selectRange(40, 50, LIST)
    expect(selected()).toEqual([50, 40])
  })

  test('区间缩回时，先前逐封勾选的不受影响', () => {
    const { toggle, selectRange } = useBatch.getState()
    toggle(20)
    toggle(50)
    selectRange(50, 10, LIST)
    selectRange(50, 40, LIST)
    expect(selected()).toEqual([50, 40, 20])
  })

  test('换了起点就是新的一段，上一段保留', () => {
    const { selectRange } = useBatch.getState()
    selectRange(50, 40, LIST)
    selectRange(20, 10, LIST)
    expect(selected()).toEqual([50, 40, 20, 10])
  })
})

test('勾上又取消后再清空：⇧ 点击的起点也一起清掉', () => {
  useBatch.getState().toggle(30)
  useBatch.getState().toggle(30)
  useBatch.getState().clear()
  expect(useBatch.getState().range).toBeNull()
})

describe('retainOnly', () => {
  test('去掉不在列表里的；没有变化时不通知订阅者', () => {
    useBatch.getState().selectAll([50, 40, 10])
    useBatch.getState().retainOnly([50, 10])
    expect(selected()).toEqual([50, 10])
    const listener = vi.fn()
    const off = useBatch.subscribe(listener)
    useBatch.getState().retainOnly(LIST)
    off()
    expect(listener).not.toHaveBeenCalled()
  })
})
