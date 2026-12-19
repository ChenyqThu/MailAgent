// 页面时钟：「今天」页所有业务节拍（牌堆的待确认退回、撤销窗口、逐封发送，任务完成后来关闭卡，
// 自动演示的每一拍）都经它调度。和 window.setTimeout 的区别：
//   - 毫秒都是 1× 值，按实验台速度换算；改速度时已排的定时器按剩余的虚拟时间重新换算；
//   - 可以冻结（演示的「暂停」、窗口不可见）：冻结期间虚拟时间不走，解冻后接着走。
// 纯 TypeScript，不依赖 React。

interface Timer {
  id: number
  due: number
  fn: () => void
}

export class PageClock {
  private speed = 1
  /** 让时钟停住的原因：frozen（演示暂停）、hidden（窗口不可见）、detached（组件卸载） */
  private readonly holds = new Set<string>()
  /** realBase 时刻的虚拟时间 */
  private base = 0
  private realBase = performance.now()
  private timers: Timer[] = []
  private serial = 0
  private handle: number | null = null

  /** 当前虚拟时间（1× 毫秒） */
  now(): number {
    return this.running() ? this.base + (performance.now() - this.realBase) * this.speed : this.base
  }

  isFrozen(): boolean {
    return this.holds.has('frozen')
  }

  /** rawMs（1× 毫秒）之后执行一次，返回取消函数 */
  after(rawMs: number, fn: () => void): () => void {
    const timer: Timer = { id: ++this.serial, due: this.now() + Math.max(0, rawMs), fn }
    this.timers.push(timer)
    this.arm()
    return () => {
      this.timers = this.timers.filter((t) => t !== timer)
      this.arm()
    }
  }

  setSpeed(speed: number): void {
    if (speed <= 0 || speed === this.speed) return
    this.rebase()
    this.speed = speed
    this.arm()
  }

  setFrozen(frozen: boolean): void {
    this.setHold('frozen', frozen)
  }

  setHidden(hidden: boolean): void {
    this.setHold('hidden', hidden)
  }

  setDetached(detached: boolean): void {
    this.setHold('detached', detached)
  }

  private setHold(key: string, on: boolean): void {
    if (on === this.holds.has(key)) return
    this.rebase()
    if (on) this.holds.add(key)
    else this.holds.delete(key)
    this.arm()
  }

  /** 清掉全部定时器（重置页面时） */
  clear(): void {
    this.timers = []
    this.arm()
  }

  dispose(): void {
    this.clear()
  }

  private running(): boolean {
    return this.holds.size === 0
  }

  /** 改状态前把虚拟时间落定 */
  private rebase(): void {
    this.base = this.now()
    this.realBase = performance.now()
  }

  private arm(): void {
    if (this.handle !== null) window.clearTimeout(this.handle)
    this.handle = null
    if (!this.running() || this.timers.length === 0) return
    const next = Math.min(...this.timers.map((t) => t.due))
    const delay = Math.max(0, (next - this.now()) / this.speed)
    this.handle = window.setTimeout(this.fire, delay)
  }

  private fire = (): void => {
    this.handle = null
    const t = this.now()
    // 1 ms 容差：setTimeout 的取整会让到期时刻差一点点
    const due = this.timers
      .filter((x) => x.due <= t + 1)
      .sort((a, b) => a.due - b.due || a.id - b.id)
    this.timers = this.timers.filter((x) => !due.includes(x))
    for (const x of due) x.fn()
    this.arm()
  }
}
