// 人物页直达通道（通讯录 WP4）。逐字镜像 components/matters/navigation.ts 的
// store-intent 形状：调用方先在 store 里点名目标 contact，再 navigate('/contacts')，
// ContactsWorkspace 消费即清（effect 里 setSelectedId + clear）。
// detail 按 id 独立拉（GET /contacts/{id}），不依赖当前列表视图包含该行 ——
// hidden/robot 的人物页也能打开。

//
// 通知中心 M2 批 B5 在同一个 store 上加了**第二条轴**：治理队列（`queueRequested`）。
// 两条轴的消费方是同一个组件（ContactsWorkspace）、语义同类（「跨页打开通讯录的某个
// 东西」），另起一个 store 只会让 workspace 订阅两份同形状的 state；两条轴各自独立
// 置位/清除，互不影响（一条 intent 落地不该把另一条吃掉）。

import { create } from 'zustand'

interface ContactNavigationState {
  targetContactId: number | null
  open(id: number): void
  clear(): void
  /** true = 有一条「打开治理队列抽屉」的待办意图（通知中心 `contact_queue` link）。 */
  queueRequested: boolean
  /**
   * 每次 `openQueue()` 严格递增，`clearQueue()` **不重置**（M3 批 C4）。
   * `ContactAgentDrawer` 恒挂载，`queueRequested` 这个布尔沿在「抽屉已经开着时
   * 再点一条通知」的场景里不会翻转（本来就是 true→true）；订阅这个 nonce 才能在
   * 那种场景下也感知到「又来了一条深链意图」，切回「待审建议」tab。
   */
  queueNonce: number
  openQueue(): void
  clearQueue(): void
  /**
   * 从上级 / 下级 / 同事卡跳到另一个人的路径，最近一次在最后。只记 id，只在通讯录页内有效：
   * 用户在列表里自己换人、或离开通讯录时清空。
   */
  trail: ReadonlyArray<{ from: number; to: number }>
  /** 从关系卡打开另一个人，并记下来处。 */
  openRelated(from: number, to: number): void
  /** 回到上一跳的来处。 */
  back(): void
  resetTrail(): void
}

export const useContactNavigation = create<ContactNavigationState>((set) => ({
  targetContactId: null,
  open: (targetContactId) => set({ targetContactId }),
  clear: () => set({ targetContactId: null }),
  queueRequested: false,
  queueNonce: 0,
  openQueue: () => set((state) => ({ queueRequested: true, queueNonce: state.queueNonce + 1 })),
  clearQueue: () => set({ queueRequested: false }),
  trail: [],
  openRelated: (from, to) =>
    set((state) => ({ trail: [...state.trail, { from, to }], targetContactId: to })),
  back: () =>
    set((state) => {
      const last = state.trail.at(-1)
      return last === undefined
        ? {}
        : { trail: state.trail.slice(0, -1), targetContactId: last.from }
    }),
  resetTrail: () => set({ trail: [] })
}))
