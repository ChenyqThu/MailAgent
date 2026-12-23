/** 09:20：一封一封读，读一封贴一个标签，读完按轻重重新排。HTML 里直接就是排好的样子。 */
import { cast } from './agent'
import { calm, EASE_OUT, wait } from './motion'

const panel = document.querySelector<HTMLElement>('[data-mail]')!
const list = panel.querySelector<HTMLElement>('[data-rows]')!
const reader = panel.querySelector<HTMLElement>('[data-reader]')!
const sorted = [...list.querySelectorAll<HTMLElement>('[data-row]')]
const sort = panel.querySelector<HTMLElement>('[data-sort]')!
const peek = panel.querySelector<HTMLElement>('[data-peek]')!
const bot = cast('mail')
bot.look(sorted[0])

if (!calm) {
  // 收到的顺序：新的在上
  const arrived = [...sorted].sort((a, b) => b.dataset.at!.localeCompare(a.dataset.at!))
  list.append(...arrived)
  panel.dataset.fresh = ''
  const byImportance = sort.textContent
  sort.textContent = sort.dataset.first!
  peek.hidden = false
  const open = (row: HTMLElement) => {
    peek.firstElementChild!.textContent = row.querySelector('.subject')!.textContent
    peek.lastElementChild!.textContent = row.querySelector('.text')!.textContent
  }
  open(arrived[0])

  let done = false
  bot.onEnter(async () => {
    if (done) return
    done = true
    await wait(250)
    for (const row of arrived) {
      bot.look(row)
      row.dataset.reading = ''
      open(row)
      await wait(230)
      row.dataset.read = ''
      row.querySelector('[data-tag]')!.animate([{ opacity: 0, transform: 'translateX(-8px)' }, {}], {
        duration: 260,
        easing: EASE_OUT,
      })
      await wait(150)
      delete row.dataset.reading
    }
    await wait(200)

    const before = sorted.map((row) => row.getBoundingClientRect().y)
    list.append(...sorted)
    delete panel.dataset.fresh
    peek.hidden = true
    sort.textContent = byImportance
    sorted.forEach((row, i) => {
      const y = before[i] - row.getBoundingClientRect().y
      if (!y) return
      const lift = i === 0
      row.animate(
        [
          { transform: `translateY(${y}px)`, zIndex: lift ? 2 : 1 },
          {
            transform: `translateY(${y * 0.5}px) scale(${lift ? 1.035 : 1})`,
            boxShadow: lift ? '0 18px 30px -14px rgb(90 30 0 / .45)' : 'none',
            zIndex: lift ? 2 : 1,
            offset: 0.45,
          },
          { transform: 'none', zIndex: lift ? 2 : 1 },
        ],
        { duration: 860, delay: lift ? 0 : 60 + i * 35, easing: EASE_OUT, fill: 'backwards' }
      )
    })
    bot.look(sorted[0])
    ;[...reader.children].forEach((el, i) =>
      el.animate([{ opacity: 0, transform: 'translateY(14px)' }, {}], {
        duration: 520,
        delay: 340 + i * 90,
        easing: EASE_OUT,
        fill: 'backwards',
      })
    )
    await wait(700)
    bot.smile()
  })
}
