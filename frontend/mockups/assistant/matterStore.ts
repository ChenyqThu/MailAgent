import { SIMS, type Task } from './data'
import {
  ENOUGH,
  INBOX,
  splitTasks,
  TOPICS,
  TRAINING,
  type LogEntry,
  type Matter
} from './matterData'
import {
  addLog,
  cancel,
  dropFromDeck,
  find,
  finishRun,
  getState,
  handOver,
  later,
  matterNamed,
  nextId,
  patch,
  patchMatter,
  pulse,
  pushUndo,
  rewrite,
  set,
  simulate,
  takeOver,
  tell,
  toDeck,
  undoTask,
  work
} from './store'

// ---- 读取 ----

export const isOpenTask = (t: Task): boolean => t.group !== 'done'
export const activeMatters = (): Matter[] =>
  getState().matters.filter((m) => !m.done && !m.archived)

const topicOf = (t: Task): (typeof TOPICS)[number] | undefined =>
  TOPICS.find((topic) => topic.words.some((w) => t.title.includes(w)))

/** 推荐归到哪：先看现有事项，再看认得出来的主题；都不像就不推荐 */
export function guess(ids: string[]): { name: string; isNew: boolean } | undefined {
  const tasks = getState().tasks.filter((t) => ids.includes(t.id))
  const score = (words: string[]): number =>
    tasks.filter((t) => words.some((w) => `${t.title}${t.from}`.includes(w))).length
  const best = activeMatters()
    .filter((m) => tasks.some((t) => t.matter !== m.name))
    .map((m) => ({ name: m.name, isNew: false, n: score(m.words) }))
    .concat(
      TOPICS.filter((topic) => !matterNamed(topic.name)).map((topic) => ({
        name: topic.name,
        isNew: true,
        n: score(topic.words)
      }))
    )
    .sort((a, b) => b.n - a.n)[0]
  return best && best.n > 0 ? best : undefined
}

/** 收集箱里同主题攒够了，提议建成事项 */
export function proposal(
  tasks: Task[],
  dismissed: string[]
): { name: string; ids: string[] } | null {
  for (const topic of TOPICS) {
    if (dismissed.includes(topic.name) || matterNamed(topic.name)) continue
    const ids = tasks
      .filter((t) => t.matter === INBOX && isOpenTask(t) && topicOf(t) === topic)
      .map((t) => t.id)
    if (ids.length >= ENOUGH) return { name: topic.name, ids }
  }
  return null
}

const short = (text: string): string => (text.length > 14 ? `${text.slice(0, 14)}…` : text)
const naming = (ids: string[]): string =>
  ids.length === 1 ? `「${short(find(ids[0])?.title ?? '')}」` : `${ids.length} 件`

// ---- 任务：做完、稍后、换人 ----

function change(ids: string[], text: string, next: (t: Task) => Partial<Task>): void {
  const { tasks, deck, runs } = getState()
  const before = tasks.filter((t) => ids.includes(t.id))
  const inDeck = ids.filter((id) => deck.includes(id))
  const running = ids.filter((id) => runs.includes(id))
  ids.forEach((id) => {
    cancel(id)
    finishRun(id)
    dropFromDeck(id, 'aside')
    patch(id, (t) => ({ bot: undefined, ...next(t) }))
  })
  set({ notices: getState().notices.filter((n) => !ids.includes(n.taskId)) })
  pushUndo(
    {
      taskId: ids[0],
      text,
      verb: '撤销',
      back: () => {
        before.forEach((t) => patch(t.id, (now) => ({ ...t, matter: now.matter })))
        inDeck.forEach((id) => toDeck(id, 'back'))
        running.forEach(resume)
      }
    },
    8
  )
}

/** 停下的活从头再跑一遍，留在它现在的事项里 */
function resume(id: string): void {
  const task = find(id)
  if (!task) return
  const sim = Object.values(SIMS).find((s) => s.taskId === id)
  if (sim) simulate(sim.key, true)
  else work(id, task.title)
  patch(id, { matter: task.matter })
}

export function complete(ids: string[]): void {
  change(ids, `${naming(ids)}做完了`, () => ({ group: 'done', now: '做完了', time: '刚刚' }))
}

export function reopen(id: string): void {
  patch(id, { group: 'next', now: '又打开了', time: '今天' })
}

export function snooze(ids: string[]): void {
  change(ids, `${naming(ids)}明早再提`, () => ({
    group: 'later',
    now: '明早再提',
    time: '明早'
  }))
}

export function takeBack(id: string): void {
  dropFromDeck(id, 'aside')
  set({ notices: getState().notices.filter((n) => n.taskId !== id) })
  takeOver(id)
}

export function giveAll(ids: string[]): void {
  ids.filter((id) => find(id)?.owner === 'me').forEach(handOver)
}

// ---- 归到事项、建事项 ----

// 撤销前事项可能改过名，所以记 id，用的时候再查名字
const idOf = (task: string): string => matterNamed(find(task)?.matter ?? '')?.id ?? 'inbox'
const nameOf = (id = 'inbox'): string => getState().matters.find((m) => m.id === id)?.name ?? INBOX

export const goMatter = (at: string): void => set({ at, tab: 'tasks', side: 'chat' })

export function fileTasks(ids: string[], to: string): void {
  const from = new Map(ids.map((id) => [id, idOf(id)]))
  const moved = ids.filter((id) => nameOf(from.get(id)) !== to)
  if (moved.length === 0) return
  const text = to === INBOX ? `${naming(moved)}移回收集箱` : `${naming(moved)}归到「${to}」`
  moved.forEach((id) => patch(id, { matter: to }))
  const target = matterNamed(to)
  if (target?.done) patchMatter(to, { done: false })
  pulse(target?.id ?? 'inbox')
  pushUndo(
    {
      taskId: moved[0],
      text,
      verb: '撤销',
      back: () => {
        moved.forEach((id) => patch(id, { matter: nameOf(from.get(id)) }))
        if (target?.done) patchMatter(nameOf(target.id), { done: true })
      }
    },
    8
  )
}

function newMatter(name: string): Matter {
  const words = TOPICS.find((t) => t.name === name)?.words ?? [name]
  const matter: Matter = {
    id: nextId('mt'),
    name,
    state: '',
    agent: 'jarvis',
    words,
    docs: [],
    people: [],
    log: [{ id: nextId('log'), time: '刚刚', text: '建了这个事项' }],
    brief: [],
    runs: [],
    chat: []
  }
  set({ matters: [matter, ...getState().matters] })
  return matter
}

/** 同名的不重复建 */
export function createMatter(name: string): void {
  goMatter((matterNamed(name) ?? newMatter(name)).id)
}

export function createWith(name: string, ids: string[]): void {
  if (name === INBOX || matterNamed(name)) return fileTasks(ids, name)
  const from = new Map(ids.map((id) => [id, idOf(id)]))
  const matter = newMatter(name)
  const tasks = ids.flatMap((id) => find(id) ?? [])
  patchMatter(name, {
    docs: tasks
      .filter((t) => t.source !== 'me')
      .map((t) => ({ source: t.source, title: t.from.replace(/^来自/, '').trim(), note: '' })),
    chat: [
      {
        id: nextId('say'),
        who: 'bot',
        text: `把 ${ids.length} 件移过来了。这个事项想做到什么、什么时候要，可以直接告诉我。`
      }
    ]
  })
  ids.forEach((id) => patch(id, { matter: name }))
  pulse(matter.id)
  pushUndo(
    {
      taskId: ids[0],
      text: `建好「${short(name)}」，移过去 ${ids.length} 件`,
      verb: '撤销',
      back: () => {
        const now = getState().matters.find((m) => m.id === matter.id)?.name
        getState()
          .tasks.filter((t) => t.matter === now)
          .forEach((t) => patch(t.id, { matter: nameOf(from.get(t.id)) }))
        set({
          matters: getState().matters.filter((m) => m.id !== matter.id),
          at: getState().at === matter.id ? 'inbox' : getState().at
        })
      }
    },
    10
  )
}

export const declineTopic = (name: string): void =>
  set({ dismissed: [...getState().dismissed, name] })

// ---- 改事项 ----

export function renameMatter(id: string, name: string): void {
  const matter = getState().matters.find((m) => m.id === id)
  if (!matter || !name || name === INBOX || matterNamed(name)) return
  set({
    matters: getState().matters.map((m) => (m.id === id ? { ...m, name } : m)),
    tasks: getState().tasks.map((t) => (t.matter === matter.name ? { ...t, matter: name } : t))
  })
}

export function closeMatter(name: string, how: 'done' | 'archived'): void {
  const matter = matterNamed(name)
  if (!matter) return
  patchMatter(name, { [how]: true })
  if (how === 'archived') goMatter('inbox')
  pushUndo(
    {
      taskId: matter.id,
      text: how === 'done' ? `「${short(name)}」完成了` : `「${short(name)}」归档了`,
      verb: '撤销',
      back: () => {
        patchMatter(nameOf(matter.id), { [how]: false })
        goMatter(matter.id)
      }
    },
    8
  )
}

export function reopenMatter(matter: Matter): void {
  // 刚标完成的，等于撤销，提示也一起收掉
  if (getState().undos.some((u) => u.taskId === matter.id)) undoTask(matter.id)
  else patchMatter(matter.name, { done: false })
}

export const editLines = (
  name: string,
  key: 'log' | 'brief',
  edit: (m: Matter) => LogEntry[] | string[]
): void => patchMatter(name, (m) => ({ [key]: edit(m) }))

// ---- 加任务 ----

const GIVE = /^(?:帮我|请你|你去|让助手|让 ?Jarvis|交给 ?Jarvis)[，,：:\s]*/i

function insert(title: string, matter: string, give: boolean): string {
  const id = nextId('t')
  const task: Task = {
    id,
    title: title.replace(GIVE, ''),
    matter,
    source: 'me',
    from: '你刚写的',
    group: 'next',
    owner: 'me',
    time: '刚刚',
    now: '还没开始',
    steps: [],
    evidence: [],
    chat: []
  }
  set({ tasks: [task, ...getState().tasks] })
  if (give || GIVE.test(title)) work(id, task.title)
  return id
}

/** 一句话里有几件就拆成几条，8 秒内能合回一条 */
export function quickAdd(text: string, matter: string, give = false): string[] {
  const titles = splitTasks(text)
  // 新的放最上面，倒着插才和写的顺序一致
  const ids = [...titles].reverse().map((t) => insert(t, matter, give))
  if (ids.length > 1)
    pushUndo(
      {
        taskId: ids[0],
        text: `拆成了 ${ids.length} 条`,
        verb: '合成一条',
        back: () => {
          ids.forEach((id) => {
            cancel(id)
            finishRun(id)
            dropFromDeck(id, 'aside')
          })
          set({ tasks: getState().tasks.filter((t) => !ids.includes(t.id)) })
          insert(text.replace(/\s*\n\s*/g, '，').trim(), matter, give)
        }
      },
      8
    )
  return ids
}

// ---- 展开和收起 ----

/** 需要你处理的同一时间只展开一件；没动过时展开第一件 */
export function openIds(
  tasks: Task[],
  opened: Record<string, string | undefined>,
  auto: boolean
): string[] {
  const forced = (t: Task): boolean | undefined => {
    const [group, on] = opened[t.id]?.split(':') ?? []
    if (group === t.group) return on === '1'
    // 看着它做完的，接着展开
    return group === 'doing' && t.group === 'need' && on === '1' ? true : undefined
  }
  const need = tasks.filter((t) => t.group === 'need')
  const first = need[0]
  const front =
    need.find((t) => forced(t)) ?? (auto && first && forced(first) !== false ? first : undefined)
  const rest = tasks.filter(
    (t) => t.group !== 'need' && (forced(t) ?? (auto && t.group === 'doing'))
  )
  return [...(front ? [front] : []), ...rest].map((t) => t.id)
}

export function toggle(task: Task, open: boolean): void {
  const { tasks, opened, about } = getState()
  const next = { ...opened }
  if (open && task.group === 'need')
    tasks
      .filter((t) => t.group === 'need' && t.matter === task.matter)
      .forEach((t) => delete next[t.id])
  next[task.id] = `${task.group}:${open ? 1 : 0}`
  set({
    opened: next,
    about: { ...about, [task.matter]: open ? task.id : undefined }
  })
}

export const forget = (matter: string): void =>
  set({ about: { ...getState().about, [matter]: undefined } })

// ---- 和事项的助手说话 ----

const ADD = /^(?:再)?(?:加|添|记)(?:一)?(?:条|件|个任务|下)[：:，,\s]*/
const DO_THIS =
  /(?:这件|这个|它|这条).{0,4}(?:你去|你来|交给你|你办|你做)|^(?:你去办|你来办|交给你了?|你来吧)[。！!]?$/
const HOW = /怎样|怎么样|进度|到哪|情况|还差/
const RULE = /^(?:以后|记住|记得|别|不要|每次|凡是)/

function answer(name: string, text: string): [string, string?] {
  const { tasks, about } = getState()
  const here = tasks.filter((t) => t.matter === name)
  const target = here.find((t) => t.id === about[name])
  if (ADD.test(text) && text.replace(ADD, '')) {
    const ids = quickAdd(text.replace(ADD, ''), name)
    return ids.length > 1 ? [`加了 ${ids.length} 条，都在「接下来」。`] : ['加好了。', ids[0]]
  }
  if (DO_THIS.test(text)) {
    const mine = here.filter((t) => t.owner === 'me' && isOpenTask(t))
    const task = target?.owner === 'me' && isOpenTask(target) ? target : mine[0]
    if (!task) return ['这里没有轮到你做的任务了，都在我这边。']
    handOver(task.id)
    return ['好，我去办，做完给你看。', task.id]
  }
  if (GIVE.test(text)) {
    const [id] = quickAdd(text, name, true)
    return ['好，现在就做。', id]
  }
  if (HOW.test(text)) {
    const count = (group: Task['group']): number => here.filter((t) => t.group === group).length
    const parts = [
      count('need') && `${count('need')} 件等你看`,
      count('doing') && `${count('doing')} 件我在做`,
      count('wait') && `${count('wait')} 件在等别人`,
      count('next') && `${count('next')} 件还没开始`
    ].filter(Boolean)
    return [parts.length > 0 ? `${parts.join('，')}。` : '现在没有没做完的任务。']
  }
  if (target?.group === 'need' && target.product?.kind === 'reply') {
    rewrite(target.id)
    return ['好，按你说的改了。', target.id]
  }
  if (RULE.test(text)) {
    patchMatter(name, (m) => ({ brief: [...m.brief, text.replace(/[。]$/, '')] }))
    return ['记住了，写进「助手该知道什么」。']
  }
  addLog(name, text)
  return ['记到进展里了。']
}

export function talk(id: string, text: string): void {
  const nameNow = (): string | undefined => getState().matters.find((m) => m.id === id)?.name
  const name = nameNow()
  if (!name) return
  patchMatter(name, (m) => ({ chat: [...m.chat, { id: nextId('say'), who: 'me', text }] }))
  set({ replying: id })
  cancel('talk')
  later('talk', 700, () => {
    const now = nameNow()
    set({ replying: undefined })
    if (now) tell(now, ...answer(now, text))
  })
}

// ---- 模拟 ----

export function addTraining(): void {
  const { tasks, dismissed } = getState()
  const home = matterNamed('客户培训')
  const have = tasks.filter(
    (t) => t.matter === INBOX && isOpenTask(t) && t.title.includes('培训')
  ).length
  const spare = TRAINING.filter((x) => !tasks.some((t) => t.title === x.title))
  const added: Task[] = spare.slice(0, home ? 1 : Math.max(1, ENOUGH - have)).map((x) => ({
    ...x,
    id: nextId('t'),
    matter: home?.name ?? INBOX,
    group: 'next',
    owner: 'me',
    time: '刚刚',
    now: '还没开始',
    steps: [],
    evidence: [],
    chat: []
  }))
  set({ tasks: [...added, ...tasks], dismissed: dismissed.filter((d) => d !== '客户培训') })
  pulse(home?.id ?? 'inbox')
}

export const trainingLeft = (tasks: Task[]): boolean =>
  TRAINING.some((x) => !tasks.some((t) => t.title === x.title))

export function clearInbox(): void {
  const { tasks } = getState()
  const ids = tasks.filter((t) => t.matter === INBOX).map((t) => t.id)
  ids.forEach((id) => {
    cancel(id)
    finishRun(id)
    dropFromDeck(id, 'aside')
  })
  const { undos, notices } = getState()
  undos.filter((u) => ids.includes(u.taskId)).forEach((u) => cancel(u.id))
  set({
    tasks: tasks.filter((t) => t.matter !== INBOX),
    undos: undos.filter((u) => !ids.includes(u.taskId)),
    notices: notices.filter((n) => !ids.includes(n.taskId))
  })
}
