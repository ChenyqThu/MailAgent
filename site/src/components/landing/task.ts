/** 14:00：打一句话，交出去，步骤一条条做完，长出一份文档。中途可以叫停，再接着做。 */
import { cast } from './agent'
import { calm, EASE_OUT, wait } from './motion'

const root = document.querySelector<HTMLElement>('[data-task]')!
const $ = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!
const strings: Record<string, string> = JSON.parse(root.dataset.strings!)
const steps = [...root.querySelectorAll<HTMLElement>('[data-step]')]
const lines = [...root.querySelectorAll<HTMLElement>('[data-record]')]
const write = $('write')
const stop = $<HTMLButtonElement>('stop')
const status = $('status')
const sheet = $('sheet')
const bot = cast('task')
bot.look(sheet)

if (!calm) {
  const byAgent = status.textContent!
  const placeholder = write.textContent!
  let resume: (() => void) | null = null
  /** 走够 ms 毫秒，叫停期间不算 */
  const work = async (ms: number) => {
    for (let spent = 0; spent < ms; spent += 100) {
      if (root.dataset.state === 'stopped') await new Promise<void>((go) => (resume = go))
      await wait(100)
    }
  }

  root.dataset.state = 'empty'
  root.dataset.doc = 'none'
  $('new').hidden = true
  steps.forEach((step) => (step.dataset.state = 'todo'))
  lines.forEach((line) => line.toggleAttribute('data-blank', true))

  stop.addEventListener('click', () => {
    if (root.dataset.state === 'running') {
      root.dataset.state = 'stopped'
      stop.textContent = strings.resume
      status.textContent = strings.stopped
      bot.be({ pose: 'idle' })
      bot.look(stop)
      bot.bob()
    } else {
      root.dataset.state = 'running'
      stop.textContent = strings.stop
      status.textContent = byAgent
      bot.be({ pose: 'thinking' })
      resume?.()
      resume = null
    }
  })

  /** 每一步各自在干什么 */
  const doing = [
    () => work(1500),
    () => work(1700),
    async () => {
      root.dataset.doc = 'draft'
      sheet.animate(
        [
          { transform: 'translate(-38%, 6%) rotate(-7deg) scale(.86)', opacity: 0 },
          { opacity: 1, offset: 0.35 },
          { transform: 'none' },
        ],
        { duration: 820, easing: EASE_OUT }
      )
      await work(600)
      for (const line of lines) {
        line.removeAttribute('data-blank')
        await work(400)
      }
    },
    async () => {
      await work(500)
      root.dataset.doc = 'full'
      await work(600)
    },
  ]

  let played = false
  bot.onEnter(async () => {
    if (played) return
    played = true
    bot.look(write)
    const field = write.parentElement!
    field.dataset.typing = ''
    const text = [...write.dataset.text!]
    const pace = Math.min(90, 1200 / text.length)
    for (let i = 1; i <= text.length; i++) {
      write.textContent = text.slice(0, i).join('')
      await wait(pace)
    }
    await wait(280)
    $('hand').dataset.on = ''
    await wait(240)
    delete $('hand').dataset.on
    delete field.dataset.typing
    write.textContent = placeholder

    // 新的一条插进列表，下面的让开；右边展开它的步骤
    root.dataset.state = 'running'
    $('group').textContent = strings.running
    $('mine').dataset.state = 'doing'
    stop.hidden = false
    const old = [...root.querySelectorAll<HTMLElement>('[data-old]')]
    const before = old[0].offsetTop
    $('new').hidden = false
    const moved = before - old[0].offsetTop
    for (const el of old) {
      el.animate([{ transform: `translateY(${moved}px)` }, {}], { duration: 520, easing: EASE_OUT })
    }
    ;[$('new'), ...$('detail').children].forEach((el, i) =>
      el.animate([{ opacity: 0, transform: 'translateY(14px)' }, {}], {
        duration: 460,
        delay: i * 70,
        easing: EASE_OUT,
        fill: 'backwards',
      })
    )
    bot.bob()
    bot.be({ pose: 'thinking' })

    for (const [i, step] of steps.entries()) {
      step.dataset.state = 'doing'
      await doing[i]()
      step.dataset.state = 'done'
    }

    root.dataset.state = 'done'
    stop.hidden = true
    $('group').textContent = strings.done
    delete $('mine').dataset.state
    bot.be({ pose: 'idle' })
    bot.look(sheet)
    await wait(400)
    bot.smile()
  })
}
