import { useEffect, useState, useSyncExternalStore } from 'react'
import { AGENTS, JARVIS } from './agents'
import {
  INITIAL_DECK,
  INITIAL_HANDLED,
  initialTasks,
  planFor,
  resultFor,
  SIMS,
  type ActionsProduct,
  type Evidence,
  type Group,
  type Handled,
  type Level,
  type Product,
  type ReplyProduct,
  type Script,
  type Sim,
  type SimKey,
  type Step,
  type Task
} from './data'
import type { Agent, BotState } from './types'

export type Page = 'today' | 'tasks' | 'agents' | 'settings'
/** 卡片离场的方向由上一个动作决定 */
export type Motion = 'send' | 'aside' | 'next' | 'prev' | 'arrive' | 'back'

export interface Undo {
  id: string
  taskId: string
  text: string
  until: number
  back: () => void
  expire?: () => void
}

export interface Notice {
  id: string
  taskId: string
  agent: string
  title: string
  body: string
  action: 'primary' | 'undo'
  label?: string
}

interface State {
  page: Page
  theme: 'light' | 'dark'
  level: Level
  agentLevel: Record<string, Level | undefined>
  tasks: Task[]
  /** 牌堆顺序，元素是任务 id */
  deck: string[]
  cur: number
  motion: Motion
  selected: string
  /** 正在跑的任务，最后一个决定主助手的状态 */
  runs: string[]
  flash: boolean
  undos: Undo[]
  notices: Notice[]
  noticeLog: { id: string; taskId: string; agent: string; title: string }[]
  handled: Handled[]
  seen: { mail: number; teams: number }
}

const fresh = (): State => ({
  page: 'today',
  theme: 'light',
  level: 'active',
  agentLevel: {},
  tasks: initialTasks(Date.now()),
  deck: INITIAL_DECK,
  cur: 0,
  motion: 'arrive',
  selected: INITIAL_DECK[0],
  runs: [],
  flash: false,
  undos: [],
  notices: [],
  noticeLog: [],
  handled: INITIAL_HANDLED,
  seen: { mail: 23, teams: 9 }
})

let state = fresh()
let serial = 0
let arrivedAt = 0
const listeners = new Set<() => void>()

function set(next: Partial<State>): void {
  state = { ...state, ...next }
  listeners.forEach((fn) => fn())
}

export function useStore(): State {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state
  )
}

export function useNow(every = 1000): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [every])
  return now
}

// ---- 计时器：按任务归类，接手、重置、卸载时能一次清掉 ----

const timers = new Map<string, Set<number>>()

function later(key: string, ms: number, fn: () => void): void {
  const group = timers.get(key) ?? new Set<number>()
  timers.set(key, group)
  const timer = window.setTimeout(() => {
    group.delete(timer)
    fn()
  }, ms)
  group.add(timer)
}

function cancel(key: string): void {
  timers.get(key)?.forEach((timer) => clearTimeout(timer))
  timers.delete(key)
}

export function stopAll(): void {
  ;[...timers.keys()].forEach(cancel)
}

export function reset(): void {
  stopAll()
  set({ ...fresh(), theme: state.theme, page: state.page })
}

// ---- 读取 ----

export const find = (id: string): Task | undefined => state.tasks.find((t) => t.id === id)
export const agentOf = (id: string): Agent => AGENTS.find((a) => a.id === id) ?? JARVIS

export function jarvisState(s: State): BotState {
  const running = s.tasks.find((t) => t.id === s.runs[s.runs.length - 1])
  if (running?.bot) return running.bot
  if (s.flash) return 'done'
  return s.deck.length > 0 ? 'waiting' : 'resting'
}

/** 正在进行的一步的文字，细节每 3 秒换一句 */
export function stepText(task: Task, now: number): string {
  const doing = task.steps.filter((s) => s.state === 'doing')
  const step = doing[doing.length - 1]
  if (!step) return task.steps.length > 0 ? '收尾' : '刚开始'
  if (!step.lines) return doing.length > 1 ? `同时做 ${doing.length} 步` : step.text
  return step.lines[Math.floor(now / 3000) % step.lines.length]
}

export const isTyping = (): boolean =>
  document.activeElement instanceof HTMLTextAreaElement ||
  document.activeElement instanceof HTMLInputElement

/** 新卡刚换到最前的一瞬间不接受回车，免得把没看过的发出去 */
export const justArrived = (): boolean => Date.now() - arrivedAt < 700

// ---- 基本改动 ----

function patch(id: string, change: Partial<Task> | ((t: Task) => Partial<Task>)): void {
  set({
    tasks: state.tasks.map((t) =>
      t.id === id ? { ...t, ...(typeof change === 'function' ? change(t) : change) } : t
    )
  })
}

function patchProduct<K extends Product['kind']>(
  id: string,
  kind: K,
  change: (p: Extract<Product, { kind: K }>) => Partial<Extract<Product, { kind: K }>>
): void {
  patch(id, (t) =>
    t.product?.kind === kind
      ? {
          product: {
            ...t.product,
            ...change(t.product as Extract<Product, { kind: K }>)
          } as Product
        }
      : {}
  )
}

function dropFromDeck(id: string, motion: Motion): void {
  const at = state.deck.indexOf(id)
  if (at < 0) return
  const deck = state.deck.filter((d) => d !== id)
  const cur = at < state.cur ? state.cur - 1 : state.cur
  set({ deck, cur: cur < deck.length ? cur : 0, motion })
}

function toDeck(id: string, motion: Motion): void {
  const deck = state.deck.filter((d) => d !== id)
  // 正在改手上这张卡时不抢位置，排到它后面
  const busy = motion === 'arrive' && !!document.activeElement?.closest('[data-draft]')
  const at = busy ? state.cur + 1 : 0
  if (!busy) arrivedAt = Date.now()
  set({
    deck: [...deck.slice(0, at), id, ...deck.slice(at)],
    cur: busy ? state.cur : 0,
    motion
  })
}

function pushUndo(undo: Omit<Undo, 'id' | 'until'>, seconds: number): void {
  const id = `u${++serial}`
  set({ undos: [{ ...undo, id, until: Date.now() + seconds * 1000 }, ...state.undos] })
  later(id, seconds * 1000, () => {
    set({ undos: state.undos.filter((u) => u.id !== id) })
    undo.expire?.()
  })
}

export function undo(id = state.undos[0]?.id): void {
  const entry = state.undos.find((u) => u.id === id)
  if (!entry) return
  cancel(entry.id)
  set({
    undos: state.undos.filter((u) => u !== entry),
    notices: state.notices.filter((n) => n.taskId !== entry.taskId)
  })
  entry.back()
}

export const undoTask = (taskId: string): void =>
  undo(state.undos.find((u) => u.taskId === taskId)?.id ?? '')

function notify(notice: Omit<Notice, 'id'>): void {
  const id = `m${++serial}`
  const { taskId, agent, title } = notice
  set({
    notices: [{ ...notice, id }, ...state.notices].slice(0, 3),
    noticeLog: [{ id, taskId, agent, title }, ...state.noticeLog]
  })
}

export const closeNotice = (id: string): void =>
  set({ notices: state.notices.filter((n) => n.id !== id) })

/** 处理完一张卡：离开牌堆，留 10 秒撤回 */
function settle(
  id: string,
  motion: Motion,
  text: string,
  change: Partial<Task>,
  also?: () => void
): void {
  const before = find(id)
  if (!before) return
  dropFromDeck(id, motion)
  patch(id, { bot: undefined, ...change })
  set({ notices: state.notices.filter((n) => n.taskId !== id) })
  pushUndo(
    {
      taskId: id,
      text,
      back: () => {
        also?.()
        patch(id, () => before)
        toDeck(id, 'back')
      }
    },
    10
  )
  if (motion === 'send') {
    set({ flash: true })
    cancel('flash')
    later('flash', 1400, () => set({ flash: false }))
  }
}

// ---- 卡片上的动作 ----

export function send(id: string): void {
  const task = find(id)
  if (task?.product?.kind !== 'reply' || task.group !== 'need' || task.product.rewriting) return
  const { short, nudge } = task.product
  settle(id, 'send', `已发给 ${short}`, {
    group: nudge ? 'wait' : 'done',
    now: nudge ? '刚催过' : '已发出',
    time: '刚刚',
    ...(nudge && task.wait ? { wait: { ...task.wait, days: 0 } } : {})
  })
}

export function aside(id: string): void {
  if (find(id)?.group !== 'need') return
  settle(id, 'aside', `「${find(id)?.title}」明早再提`, {
    group: 'later',
    now: '你放一边了',
    time: '明早'
  })
}

export function acknowledge(id: string): void {
  settle(id, 'send', '看过了，材料留在任务里', { group: 'done', now: '看过了', time: '刚刚' })
}

export function decide(id: string, option: string): void {
  const product = find(id)?.product
  if (product?.kind !== 'decide') return
  const label = product.options.find((o) => o.id === option)?.label
  settle(id, 'send', `定了${label}`, {
    group: 'done',
    now: `定了${label}`,
    time: '刚刚',
    product: { ...product, chosen: option }
  })
}

export function createActions(id: string): void {
  const task = find(id)
  if (task?.product?.kind !== 'actions') return
  const picked = task.product.items.filter((item) => item.on)
  if (picked.length === 0) return
  const created: Task[] = picked.map((item) => ({
    id: `a${++serial}`,
    title: item.text,
    matter: task.matter,
    source: 'calendar',
    from: task.from,
    group: item.owner === 'jarvis' ? 'doing' : 'next',
    owner: item.owner,
    time: item.owner === 'jarvis' ? '刚刚' : '本周',
    now: '还没开始',
    bot: item.owner === 'jarvis' ? 'running' : undefined,
    startedAt: Date.now(),
    steps:
      item.owner === 'jarvis'
        ? [
            {
              id: 's1',
              text: '找相关的邮件',
              state: 'doing',
              lines: ['找相关的邮件', '看以前怎么做的', '写第一版']
            },
            { id: 's2', text: '写好给你看', state: 'todo' }
          ]
        : [],
    evidence: task.evidence,
    chat: []
  }))
  const ids = created.map((t) => t.id)
  settle(
    id,
    'send',
    `建好 ${picked.length} 条`,
    { group: 'done', now: `建好 ${picked.length} 条`, time: '刚刚' },
    () => {
      ids.forEach(cancel)
      set({
        tasks: state.tasks.filter((t) => !ids.includes(t.id)),
        deck: state.deck.filter((d) => !ids.includes(d))
      })
    }
  )
  set({ tasks: [...created, ...state.tasks] })
}

export function dismiss(id: string): void {
  settle(id, 'aside', '不处理了', { group: 'done', now: '你说不用', time: '刚刚' })
}

/** 当前卡片的主按钮，回车和通知上的按钮走同一条路 */
export function primary(id: string): void {
  const product = find(id)?.product
  if (!product || !state.deck.includes(id)) return
  if (product.kind === 'reply') send(id)
  else if (product.kind === 'prep') {
    if (product.open) acknowledge(id)
    else setOpen(id, true)
  } else if (product.kind === 'decide') {
    decide(id, (product.options.find((o) => o.lean) ?? product.options[0]).id)
  } else if (product.kind === 'actions') createActions(id)
  else begin(id)
}

export function edit(id: string, text: string): void {
  patchProduct(id, 'reply', (p) => ({
    drafts: p.drafts.map((d, i) => (i === p.version ? text : d))
  }))
}

export function rewrite(id: string): void {
  const product = find(id)?.product
  if (product?.kind !== 'reply' || product.rewriting) return
  patchProduct(id, 'reply', () => ({ rewriting: true }))
  later(id, 600, () =>
    patchProduct(id, 'reply', (p: ReplyProduct) => ({
      rewriting: false,
      version: (p.version + 1) % p.drafts.length
    }))
  )
}

export const setOpen = (id: string, open: boolean): void =>
  patchProduct(id, 'prep', () => ({ open }))

export function setAction(
  id: string,
  index: number,
  change: Partial<ActionsProduct['items'][0]>
): void {
  patchProduct(id, 'actions', (p) => ({
    items: p.items.map((item, i) => (i === index ? { ...item, ...change } : item))
  }))
}

export function flip(by: 1 | -1): void {
  const n = state.deck.length
  if (n < 2) return
  set({ cur: (state.cur + by + n) % n, motion: by > 0 ? 'next' : 'prev' })
}

// ---- 执行一段脚本 ----

function finishRun(id: string): void {
  set({ runs: state.runs.filter((r) => r !== id) })
}

function runScript(id: string, script: Script, from: number, done: () => void): void {
  set({ runs: [...state.runs.filter((r) => r !== id), id] })
  const stage = (n: number): void => {
    if (n >= script.length) {
      later(id, 450, () => {
        finishRun(id)
        done()
      })
      return
    }
    let left = script[n].length
    script[n].forEach((item, i) => {
      const stepId = `r${n}-${i}`
      later(id, 180 + i * 260, () => {
        patch(id, (t) => ({
          bot: item.bot,
          steps: [...t.steps, { id: stepId, text: item.text, state: 'doing' } satisfies Step]
        }))
        later(id, item.ms, () => {
          patch(id, (t) => ({
            steps: t.steps.map((s) => (s.id === stepId ? { ...s, state: 'done' } : s))
          }))
          if (--left === 0) stage(n + 1)
        })
      })
    })
  }
  stage(from)
}

/** 做完了：进「需要你」，排到牌堆最前，弹一条通知 */
function present(
  id: string,
  product: Product,
  evidence: Evidence[],
  now: string,
  notice: { title: string; body: string; label: string }
): void {
  const agent = find(id)?.owner ?? 'jarvis'
  patch(id, { group: 'need', product, evidence, now, bot: undefined, time: '刚刚', trail: false })
  toDeck(id, 'arrive')
  notify({ taskId: id, agent, action: 'primary', ...notice })
}

const DONE_AS: Record<Product['kind'], [string, string]> = {
  reply: ['写好了', '发送'],
  prep: ['材料齐了', '打开材料'],
  actions: ['待办整理好了', '全部建好'],
  decide: ['等你定', '选好'],
  ask: ['问你要不要处理', '开始']
}

function deliver(sim: Sim): void {
  const id = sim.taskId
  const product = sim.product
  if (sim.internal && product.kind === 'reply' && levelOf(sim.agent) === 'free' && !product.nudge) {
    autoReply(sim, product)
    return
  }
  const [done, label] = DONE_AS[product.kind]
  const now = product.kind === 'reply' && product.nudge ? '催办写好了' : done
  present(id, product, sim.evidence, now, { ...sim.notice, label })
}

function autoReply(sim: Sim, product: ReplyProduct): void {
  const id = sim.taskId
  patch(id, {
    group: 'done',
    now: '已直接回复',
    time: '刚刚',
    bot: undefined,
    trail: false,
    product,
    evidence: sim.evidence
  })
  pushUndo(
    {
      taskId: id,
      text: `已回复 ${product.short}`,
      back: () => {
        patch(id, { group: 'need', now: '撤回了，等你看' })
        toDeck(id, 'back')
      },
      expire: () =>
        set({
          handled: [
            {
              id: `h${++serial}`,
              text: `在「${product.subject}」回复了 ${product.short}`,
              final: true
            },
            ...state.handled
          ]
        })
    },
    60
  )
  notify({
    taskId: id,
    agent: sim.agent,
    title: `已回复 ${product.short}`,
    body: product.drafts[0],
    action: 'undo'
  })
}

export const levelOf = (agent: string): Level => state.agentLevel[agent] ?? state.level

/** force：人点了「现在就催」，不用再问一遍 */
export function simulate(key: SimKey, force = false): void {
  const sim = SIMS[key]
  const id = sim.taskId
  cancel(id)
  state.undos.filter((u) => u.taskId === id).forEach((u) => cancel(u.id))
  const base = initialTasks(Date.now()).find((t) => t.id === id)
  const task: Task = {
    id,
    title: sim.title,
    matter: sim.matter,
    source: sim.source,
    from: sim.from,
    group: 'doing',
    owner: sim.agent,
    time: '刚刚',
    now: '',
    bot: 'checking',
    startedAt: Date.now(),
    steps: [],
    trail: true,
    evidence: [],
    wait: base?.wait && { ...base.wait, days: force ? base.wait.days : base.wait.auto },
    chat: []
  }
  const deck = state.deck.filter((d) => d !== id)
  set({
    tasks: [task, ...state.tasks.filter((t) => t.id !== id)],
    deck,
    cur: state.cur < deck.length ? state.cur : 0,
    undos: state.undos.filter((u) => u.taskId !== id),
    notices: state.notices.filter((n) => n.taskId !== id),
    seen: {
      mail: state.seen.mail + (key === 'mail' ? 1 : 0),
      teams: state.seen.teams + (key === 'teams' ? 1 : 0)
    }
  })
  if (levelOf(sim.agent) === 'careful' && !force) {
    runScript(id, sim.script.slice(0, 1), 0, () => {
      const product: Product = { kind: 'ask', sim: key, ...sim.ask }
      present(id, product, sim.evidence.slice(0, 1), DONE_AS.ask[0], {
        title: sim.ask.title,
        body: sim.ask.text,
        label: DONE_AS.ask[1]
      })
    })
    return
  }
  runScript(id, sim.script, 0, () => deliver(sim))
}

/** 「谨慎」档点了开始，从第二步接着做 */
export function begin(id: string): void {
  const product = find(id)?.product
  if (product?.kind !== 'ask') return
  const sim = SIMS[product.sim]
  dropFromDeck(id, 'send')
  patch(id, {
    group: 'doing',
    product: undefined,
    bot: 'running',
    trail: true,
    startedAt: Date.now()
  })
  set({ notices: state.notices.filter((n) => n.taskId !== id) })
  runScript(id, sim.script, 1, () => deliver(sim))
}

function work(id: string, title: string): void {
  patch(id, {
    owner: 'jarvis',
    group: 'doing',
    bot: 'checking',
    startedAt: Date.now(),
    steps: [],
    time: '刚刚',
    trail: true
  })
  runScript(id, planFor(title), 0, () => {
    const { product, evidence } = resultFor(title)
    present(id, product, evidence, '第一版写好了', {
      title: product.title,
      body: product.points[0],
      label: DONE_AS.prep[1]
    })
  })
}

// ---- 任务页 ----

export function addTask(title: string): void {
  const id = `t${++serial}`
  const task: Task = {
    id,
    title,
    matter: /发布/.test(title) ? 'Q1 发布' : /访谈/.test(title) ? '客户访谈' : '未归类',
    source: 'me',
    from: '你刚写的',
    group: 'doing',
    owner: 'jarvis',
    time: '刚刚',
    now: '',
    steps: [],
    evidence: [],
    chat: []
  }
  set({ tasks: [task, ...state.tasks], selected: id })
  work(id, title)
}

export function handOver(id: string): void {
  const task = find(id)
  if (task) work(id, task.title)
}

export function takeOver(id: string): void {
  cancel(id)
  finishRun(id)
  patch(id, {
    owner: 'me',
    group: 'next',
    bot: undefined,
    now: '你来做',
    time: '今天',
    trail: false
  })
}

const pick = (text: string): string => (text.length > 16 ? `${text.slice(0, 16)}…` : text)

export function say(id: string, text: string): void {
  const task = find(id)
  if (!task) return
  patch(id, (t) => ({ chat: [...t.chat, { who: 'me', text }] }))
  const working = task.group === 'doing'
  const draft = task.group === 'need' && task.product?.kind === 'reply'
  const stepId = `c${++serial}`
  later(id, 700, () => {
    patch(id, (t) => ({
      chat: [
        ...t.chat,
        {
          who: 'bot',
          text: draft
            ? '好，按你说的改了。'
            : working
              ? '好，加了一步，做完手上这步就做。'
              : '记下了，做的时候会照这个来。'
        }
      ],
      steps: [
        ...t.steps,
        { id: stepId, text: `按你说的：${pick(text)}`, state: draft ? 'doing' : 'todo' }
      ]
    }))
    if (!draft) return
    rewrite(id)
    later(id, 900, () =>
      patch(id, (t) => ({
        steps: t.steps.map((s) => (s.id === stepId ? { ...s, state: 'done' } : s))
      }))
    )
  })
}

export function setHandled(id: string, undone: boolean): void {
  set({ handled: state.handled.map((h) => (h.id === id ? { ...h, undone } : h)) })
}

// ---- 导航和设置 ----

export const go = (page: Page): void => set({ page })
export const select = (id: string): void => set({ selected: id })
export const openTask = (id: string): void => set({ page: 'tasks', selected: id })
export const setTheme = (theme: State['theme']): void => set({ theme })
export const setLevel = (level: Level): void => set({ level })
export const setAgentLevel = (id: string, level: Level | undefined): void =>
  set({ agentLevel: { ...state.agentLevel, [id]: level } })

/** 通知上的「看看」：在牌堆里就翻到那张，不在就去任务页 */
export function look(id: string): void {
  const at = state.deck.indexOf(id)
  set({ notices: state.notices.filter((n) => n.taskId !== id) })
  if (at < 0 || state.page === 'tasks') openTask(id)
  else set({ page: 'today', cur: at, motion: 'back' })
}

export const GROUPS: { id: Group; name: string }[] = [
  { id: 'need', name: '需要你' },
  { id: 'doing', name: '正在做' },
  { id: 'next', name: '接下来' },
  { id: 'wait', name: '等别人' },
  { id: 'later', name: '稍后' },
  { id: 'done', name: '已完成' }
]
