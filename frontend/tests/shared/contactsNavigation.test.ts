// 通讯录 WP4 —— 人物页直达通道 store（镜像 matters/navigation 的形状）。
// 消费方（ContactsWorkspace effect）依赖「open 落 target → 消费即 clear」这条
// 时序契约；这里钉纯 store 逻辑。

import { describe, expect, test } from 'vitest'

import { useContactNavigation } from '../../src/shared/components/contacts/navigation'

describe('useContactNavigation', () => {
  test('initial target is null', () => {
    expect(useContactNavigation.getState().targetContactId).toBeNull()
  })

  test('open(id) stamps the target; clear() resets', () => {
    useContactNavigation.getState().open(42)
    expect(useContactNavigation.getState().targetContactId).toBe(42)
    useContactNavigation.getState().clear()
    expect(useContactNavigation.getState().targetContactId).toBeNull()
  })

  test('successive open() calls keep the latest target', () => {
    useContactNavigation.getState().open(1)
    useContactNavigation.getState().open(7)
    expect(useContactNavigation.getState().targetContactId).toBe(7)
    useContactNavigation.getState().clear()
  })
})

// 通知中心 M2 批 B5 —— 同一个 store 上的第二条轴（治理队列抽屉）。ContactsWorkspace 的
// 两个 effect 各订阅一条，两条轴必须**互不干扰**：一条落地清掉另一条，就会出现
// 「点通知开了队列、却把用户点名要看的那个人吃掉」这种谁也复现不了的串味。
describe('useContactNavigation — 治理队列轴', () => {
  test('initial queueRequested is false', () => {
    expect(useContactNavigation.getState().queueRequested).toBe(false)
  })

  test('openQueue() 置位；clearQueue() 复位', () => {
    useContactNavigation.getState().openQueue()
    expect(useContactNavigation.getState().queueRequested).toBe(true)
    useContactNavigation.getState().clearQueue()
    expect(useContactNavigation.getState().queueRequested).toBe(false)
  })

  test('两条轴互不干扰：清一条不动另一条', () => {
    useContactNavigation.getState().open(11)
    useContactNavigation.getState().openQueue()

    useContactNavigation.getState().clearQueue()
    expect(useContactNavigation.getState().targetContactId).toBe(11)

    useContactNavigation.getState().openQueue()
    useContactNavigation.getState().clear()
    expect(useContactNavigation.getState().queueRequested).toBe(true)

    useContactNavigation.getState().clearQueue()
  })
})

// M3 批 C4 —— `queueNonce`：抽屉恒挂载，`queueRequested` 的布尔沿在「抽屉已经开着时
// 再来一条深链」场景里不会翻转（true→true），必须有个只增不减的计数器让消费方感知到
// 「又来了一条」。
describe('useContactNavigation — queueNonce', () => {
  test('openQueue() 严格递增；clearQueue() 不重置', () => {
    const before = useContactNavigation.getState().queueNonce
    useContactNavigation.getState().openQueue()
    expect(useContactNavigation.getState().queueNonce).toBe(before + 1)
    useContactNavigation.getState().clearQueue()
    expect(useContactNavigation.getState().queueNonce).toBe(before + 1)
    useContactNavigation.getState().openQueue()
    expect(useContactNavigation.getState().queueNonce).toBe(before + 2)
    useContactNavigation.getState().clearQueue()
  })
})

// 从上级 / 下级 / 同事卡跳到另一个人后，能回到刚才那个人。
describe('useContactNavigation — 关系跳转的回退路径', () => {
  test('openRelated 记下来处并打开目标；back 回到来处，一层层退', () => {
    const nav = useContactNavigation.getState()
    nav.resetTrail()
    nav.openRelated(1, 2)
    expect(useContactNavigation.getState().targetContactId).toBe(2)
    useContactNavigation.getState().clear()
    useContactNavigation.getState().openRelated(2, 3)
    useContactNavigation.getState().clear()

    useContactNavigation.getState().back()
    expect(useContactNavigation.getState().targetContactId).toBe(2)
    useContactNavigation.getState().clear()
    useContactNavigation.getState().back()
    expect(useContactNavigation.getState().targetContactId).toBe(1)
    expect(useContactNavigation.getState().trail).toEqual([])
    useContactNavigation.getState().clear()
  })

  test('back 在没有路径时什么都不做；resetTrail 清空', () => {
    useContactNavigation.getState().resetTrail()
    useContactNavigation.getState().back()
    expect(useContactNavigation.getState().targetContactId).toBeNull()
    useContactNavigation.getState().openRelated(5, 6)
    useContactNavigation.getState().clear()
    useContactNavigation.getState().resetTrail()
    expect(useContactNavigation.getState().trail).toEqual([])
  })
})
