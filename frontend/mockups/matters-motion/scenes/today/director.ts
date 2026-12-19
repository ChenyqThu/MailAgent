// 自动演示：按脚本走两段（早上、多步任务），每一拍调用的都是真人操作的同一组入口
// （牌堆的 primary / setAside、页面的 setBriefing / submitQuick / startProposals / goAnswer ……），
// 没有另写的假动画。
//
// - 暂停：冻结页面时钟和全部运行，画面停在这一帧；继续后接着走。
// - 接手：演示进行中用户一旦自己操作（点、按键、拖、滚动），演示停在当前这一拍，控制权交还给用户；
//   点「继续演示」时按当时的状态接着走——已经被用户处理掉的那一步会跳过。
// - 每一拍的等待走页面时钟（跟实验台速度，冻结时不走），再乘「演示节拍」旋钮。

import type { TodayStore } from './store'
import { QUICK_ADD_DEMO, closeCardId, isReviewPrep } from './data'

export type DemoPhase = 'idle' | 'playing' | 'paused' | 'ended'

export interface DemoState {
  phase: DemoPhase
  /** 暂停的原因：点了「暂停」，或用户自己动手（接手） */
  reason: 'button' | 'takeover' | null
  /** 第几段（1 早上，2 多步任务），0 表示还没开始 */
  segment: 0 | 1 | 2
  /** 旁白：当前在演什么 */
  line: string
  lineId: number
}

export interface DemoUi {
  /** 镜头：把页面滚到某一处。返回的 Promise 在滚完时 resolve */
  scrollTo(target: 'top' | 'deck' | 'doing' | 'agenda' | { task: string }): Promise<void>
  /** 「逐张过」：和点简报里的按钮完全相同 */
  reviewDecisions(): void
  /** 「去回答」：和点步骤上的按钮完全相同 */
  /** 镜头先移到牌堆，再把那张卡调到最前 */
  goAnswer(decisionId: string): Promise<void>
}

export interface DemoKnobs {
  /** 每一拍停留的倍数 */
  pace: number
  /** 打字间隔（1× 毫秒） */
  typeMs: number
  /** 减少动效：旁白不提转环、流光这些不会出现的东西 */
  reduced: boolean
}

class Cancelled extends Error {}

export const SEGMENT_NAME = { 1: '早上', 2: '多步任务' } as const

export class Director {
  private state: DemoState = { phase: 'idle', reason: null, segment: 0, line: '', lineId: 0 }
  private readonly listeners = new Set<() => void>()
  private token = 0
  private gates: Array<() => void> = []

  constructor(
    private readonly store: TodayStore,
    private readonly ui: () => DemoUi,
    private readonly knobs: () => DemoKnobs
  ) {}

  getState = (): DemoState => this.state

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private set(patch: Partial<DemoState>): void {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }

  // ── 控制 ──────────────────────────────────────────────────────────────

  play(): void {
    const token = ++this.token
    this.flushGates()
    this.store.setFrozen(false)
    this.set({
      phase: 'playing',
      reason: null,
      segment: 1,
      line: '',
      lineId: this.state.lineId + 1
    })
    this.script(token).then(
      () => {
        if (token !== this.token) return
        this.set({
          phase: 'ended',
          reason: null,
          line: '演示结束。可以接着在页面上操作，或点「重来」再看一遍',
          lineId: this.state.lineId + 1
        })
      },
      (err: unknown) => {
        if (err instanceof Cancelled) return
        throw err
      }
    )
  }

  pause(reason: 'button' | 'takeover'): void {
    if (this.state.phase !== 'playing') return
    if (reason === 'button') this.store.setFrozen(true)
    this.set({ phase: 'paused', reason })
  }

  /**
   * 用户动手：演示中就暂停并交出控制；已经用按钮暂停（页面冻结）时，解冻页面让操作生效，
   * 演示仍停着，之后可以「继续」
   */
  takeover(): void {
    if (this.state.phase === 'playing') this.pause('takeover')
    else if (this.state.phase === 'paused' && this.state.reason === 'button') {
      this.store.setFrozen(false)
      this.set({ reason: 'takeover' })
    }
  }

  resume(): void {
    if (this.state.phase !== 'paused') return
    this.store.setFrozen(false)
    this.set({ phase: 'playing', reason: null })
    this.flushGates()
  }

  /** 结束演示，页面保持现状 */
  stop(): void {
    this.token++
    this.store.setFrozen(false)
    this.flushGates()
    this.set({ phase: 'idle', reason: null, segment: 0, line: '', lineId: this.state.lineId + 1 })
  }

  dispose(): void {
    this.token++
    this.flushGates()
  }

  // ── 脚本工具 ──────────────────────────────────────────────────────────

  private flushGates(): void {
    const list = this.gates
    this.gates = []
    for (const g of list) g()
  }

  private check(token: number): void {
    if (token !== this.token) throw new Cancelled()
  }

  /** 旁白：减少动效时换成不提动效的说法 */
  private alt(full: string, reduced: string): string {
    return this.knobs().reduced ? reduced : full
  }

  /** 暂停时停在这里 */
  private async gate(token: number): Promise<void> {
    this.check(token)
    while (this.state.phase === 'paused') {
      await new Promise<void>((resolve) => this.gates.push(resolve))
      this.check(token)
    }
  }

  /** 等 ms（1× 毫秒，页面时钟）；暂停期间不计时 */
  private async wait(token: number, ms: number): Promise<void> {
    let left = ms
    while (left > 0) {
      await this.gate(token)
      const chunk = Math.min(left, 120)
      const t0 = this.store.clock.now()
      await new Promise<void>((resolve) => this.store.clock.after(chunk, resolve))
      this.check(token)
      if (this.state.phase === 'playing') left -= Math.max(chunk, this.store.clock.now() - t0)
    }
  }

  /** 一拍：乘上「演示节拍」 */
  private beat(token: number, ms: number): Promise<void> {
    return this.wait(token, ms * this.knobs().pace)
  }

  /** 等到条件成立（或超时），然后过一下暂停闸 */
  private async until(token: number, pred: () => boolean, maxMs = 20000): Promise<void> {
    await new Promise<void>((resolve) => {
      let done = false
      const offs: Array<() => void> = []
      const finish = (): void => {
        if (done) return
        done = true
        for (const off of offs) off()
        resolve()
      }
      const test = (): void => {
        if (token !== this.token || pred()) finish()
      }
      offs.push(this.store.subscribe(test))
      offs.push(this.store.deck.subscribe(test))
      offs.push(this.subscribe(test))
      offs.push(this.store.clock.after(maxMs, finish))
      test()
    })
    await this.gate(token)
  }

  private say(token: number, line: string): void {
    this.check(token)
    this.set({ line, lineId: this.state.lineId + 1 })
  }

  private front(): string | undefined {
    return this.store.deck.getState().queue[0]?.card.id
  }

  private inDeck(id: string): boolean {
    return this.store.deck.getState().queue.some((e) => e.card.id === id)
  }

  // ── 脚本 ──────────────────────────────────────────────────────────────

  private async script(token: number): Promise<void> {
    const { store } = this
    const deck = store.deck
    const ui = (): DemoUi => this.ui()

    // ── 第一段：早上 ──
    this.set({ segment: 1 })
    store.reset()
    await ui().scrollTo('top')
    this.say(token, '早上打开 App：简报条写着「今天有 3 件事需要我」，牌堆里是同样的 3 张卡')
    await this.beat(token, 2400)

    this.say(
      token,
      this.alt(
        '展开简报：最重要的三件事、今天的会、昨天助手做完的事，按段显现',
        '展开简报：最重要的三件事、今天的会、昨天助手做完的事，一次全部显示'
      )
    )
    store.setBriefing(true)
    await this.until(token, () => store.getState().briefing.revealed, 9000)
    await this.beat(token, 1600)

    this.say(token, '点「逐张过」：简报收起，从第一张卡开始')
    ui().reviewDecisions()
    await this.beat(token, 1500)

    if (this.front() === 'dc-reply-lin') {
      this.say(
        token,
        '第一张是昨晚客户回信后起草的回复。对外动作多一拍：先进入待确认，写明收件人和渠道'
      )
      deck.primary({ via: 'auto' })
      await this.beat(token, 2600)
    }
    await this.gate(token)
    if (deck.getState().armed && this.front() === 'dc-reply-lin') {
      this.say(
        token,
        this.alt(
          '再按一次才发：卡片抛出，下一张升起；底部倒计时 5 秒，期间按 Z 可撤销',
          '再按一次才发：卡片淡出，下一张接上；底部倒计时 5 秒，期间按 Z 可撤销'
        )
      )
      deck.primary({ via: 'auto' })
      await this.beat(token, 2600)
    }
    await this.gate(token)
    if (this.front() === 'dc-missing-data') {
      this.say(token, '第二张：评审材料缺一页数据。选「让助手去 Notion 里找」，助手接着去做')
      deck.primary({ via: 'auto' })
      await this.beat(token, 2600)
    }
    await this.gate(token)
    if (this.front() === 'dc-start-quote') {
      this.say(token, '第三张是一条建议，选「稍后」：周四再提醒，今天不占位置')
      deck.setAside({ via: 'auto' })
      await this.beat(token, 2000)
    }

    const findTask = (): string | undefined =>
      store.getState().tasks.find((t) => t.id.startsWith('t-find-'))?.id
    if (deck.getState().queue.length === 0) {
      this.say(token, '三张过完，牌堆收起。顶部的标记换成「助手正在做」：它还在 Notion 里找数据')
      await this.beat(token, 1200)
    }
    const fid = findTask()
    if (fid) {
      await this.until(token, () => store.snapshotOf(fid)?.phase === 'done', 15000)
      this.say(token, '找到了：任务进入「待审阅」，顶部标记打一个勾')
      await this.until(token, () => this.inDeck(closeCardId(fid)), 9000)
      this.say(token, '随后来一张「确认关闭」卡：看过产出再决定，先留着')
      await this.beat(token, 2800)
    }

    // ── 第二段：多步任务 ──
    this.set({ segment: 2 })
    this.say(token, '第二段 · 多步任务：在快速添加里写下一件事')
    await ui().scrollTo('doing')
    await this.beat(token, 600)
    if (store.getState().quick.phase === 'idle') {
      for (let i = 1; i <= QUICK_ADD_DEMO.length; i++) {
        await this.gate(token)
        store.setDraft(QUICK_ADD_DEMO.slice(0, i))
        await this.wait(token, this.knobs().typeMs)
      }
      await this.beat(token, 500)
      await this.gate(token)
      store.submitQuick()
      this.say(token, '提交后助手先把它拆成任务')
    }
    await this.until(token, () => store.getState().quick.phase === 'proposed', 6000)
    this.say(token, '拆好了：5 步，前三步并行。可以「开始」「稍后」，几件一起时还有「全部开始」')
    await this.beat(token, 2200)

    const proposal = store.getState().quick.proposals.find((p) => isReviewPrep(p.title))
    if (proposal) {
      this.say(token, '点「开始」：任务移进「助手正在做」，马上跑起来')
      store.startProposals([proposal.id])
      await this.beat(token, 1100)
    }
    const runTask = store.getState().tasks.find((t) => isReviewPrep(t.title) && t.engine)
    if (!runTask) return
    const phase = (): string | undefined => store.snapshotOf(runTask.id)?.phase

    await this.gate(token)
    if (!store.getState().expanded[runTask.id]) store.toggleExpanded(runTask.id, true)
    this.say(
      token,
      this.alt(
        '展开看步骤：前三步并行，各自转着环；流光只跟最近有输出的那一步',
        '展开看步骤：前三步并行；减少动效时不转环、不走流光，最近有输出的那一步文字加粗'
      )
    )
    await this.until(token, () => phase() === 'needs-me' || phase() === 'done', 16000)

    if (phase() === 'needs-me') {
      this.say(
        token,
        this.alt(
          '第 4 步要问我：新卡加到牌堆底部，不打断前牌，顶部计数跳一下',
          '第 4 步要问我：新卡加到牌堆底部，不打断前牌，顶部计数加一'
        )
      )
      await this.beat(token, 2800)
      if (phase() === 'needs-me') {
        this.say(token, '点步骤上的「去回答」：那张卡调到牌堆最前')
        await ui().goAnswer('dc-run-board')
        await this.beat(token, 1500)
      }
      await this.gate(token)
      if (this.front() === 'dc-run-board') {
        this.say(
          token,
          this.alt(
            '选推荐的「按门店汇总」：卡片抛出，运行接着往下走',
            '选推荐的「按门店汇总」：卡片淡出，运行接着往下走'
          )
        )
        deck.primary({ via: 'auto' })
        await this.beat(token, 1300)
      }
      await ui().scrollTo({ task: runTask.id })
      this.say(token, '回到任务：第 4 步读完看板，第 5 步写议程')
    }
    await this.until(token, () => phase() === 'done', 16000)
    this.say(
      token,
      this.alt(
        '五步跑完：清单收起成一行摘要，产出卡片依次出现',
        '五步跑完：清单收起成一行摘要，产出卡片显示出来'
      )
    )
    await this.beat(token, 2600)
    await this.until(token, () => this.inDeck(closeCardId(runTask.id)), 9000)
    this.say(token, '任务进入「待审阅」，随后来一张「确认关闭」卡，留给我来决定')
    await this.beat(token, 2400)
  }
}
