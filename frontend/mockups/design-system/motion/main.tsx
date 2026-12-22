// 原型用的动态图标和 Agent 头像。图标直接用产品里的组件，缺的取自 AnimateIcons；头像用 mockups/assistant 的 Bot。
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Bot } from '../../assistant/Bot'
import type { BotProps } from '../../assistant/types'
import { EXT, OWN } from './icons.gen'

const calm = matchMedia('(prefers-reduced-motion: reduce)')

// ── 图标：指针进入可点的控件，控件的第一个图标播一次 ──────────
const HOST = 'button, .li.go, [data-rail]'
// 只表示方向、勾选、拖动的图标不动
const STILL = /^(chevron-|check$|grip|loader|arrow-(left|right|up)$|minus$|x$)/

function Ext({ I, ...rest }: { I: React.ComponentType<any>; size: number }): React.ReactElement {
  const ref = React.useRef<{ startAnimation(): void }>(null)
  React.useEffect(() => {
    ref.current?.startAnimation()
  }, [])
  return <I ref={ref} isAnimated duration={0.5} {...rest} />
}

interface Play {
  host: Element
  svg: SVGElement
  box: HTMLElement
  root: Root
}
let now: Play | null = null

function stop(): void {
  if (!now) return
  const { svg, box, root } = now
  now = null
  svg.style.display = ''
  box.remove()
  queueMicrotask(() => root.unmount())
}

function play(host: Element): void {
  stop()
  const svg = [...host.querySelectorAll<SVGElement>('svg[data-i]')].find(
    (s) => s.closest(HOST) === host && !STILL.test(s.dataset.i ?? '')
  )
  const name = svg?.dataset.i ?? ''
  if (!svg || !(name in OWN || name in EXT)) return
  const size = Number(svg.getAttribute('width'))
  const box = document.createElement('span')
  box.className = 'ani'
  box.style.setProperty('--sw', svg.getAttribute('stroke-width') ?? '1.75')
  svg.before(box)
  const root = createRoot(box)
  const I = OWN[name]
  flushSync(() =>
    root.render(I ? <I size={size} active /> : <Ext I={EXT[name]} size={size} />)
  )
  svg.style.display = 'none'
  now = { host, svg, box, root }
}

function enter(target: EventTarget | null): void {
  const host = target instanceof Element ? target.closest(HOST) : null
  if (now && now.host === host && now.box.isConnected) return
  if (host && !calm.matches && !(host as HTMLButtonElement).disabled) play(host)
  else stop()
}
document.addEventListener('pointerover', (e) => e.pointerType !== 'touch' && enter(e.target))
document.documentElement.addEventListener('pointerleave', stop)
document.addEventListener('focusin', (e) => {
  if ((e.target as Element).matches(':focus-visible')) enter(e.target)
})

// ── 头像：静止的直接出 HTML；要动的挂上去，同时最多 4 个 ─────────
const MAX_LIVE = 4
const cache = new Map<string, string>()
const live = new Map<HTMLElement, Root>()
let count = 0

function markup(props: BotProps): string {
  const key = JSON.stringify(props)
  let html = cache.get(key)
  if (html === undefined) {
    // 外形在挂载后才画上去，所以先真的挂一次再取 HTML；前缀避免不同头像的裁剪路径重名
    const box = document.createElement('span')
    const root = createRoot(box, { identifierPrefix: `s${cache.size}` })
    flushSync(() => root.render(<Bot {...props} />))
    html = box.innerHTML
    root.unmount()
    cache.set(key, html)
  }
  return html
}

function bot(props: BotProps): string {
  const { live: moving, ...still } = props
  if (!moving && props.look.style !== 'plush') return markup(still)
  const data = JSON.stringify(props).replace(/"/g, '&quot;')
  return `<span class="botl" data-bot="${data}">${markup({ ...still, look: { ...still.look, style: 'flat' } })}</span>`
}

function mount(): void {
  for (const [el, root] of live) {
    if (el.isConnected) continue
    live.delete(el)
    queueMicrotask(() => root.unmount())
  }
  let moving = [...live.keys()].filter((el) => el.dataset.live).length
  document.querySelectorAll<HTMLElement>('[data-bot]').forEach((el) => {
    if (live.has(el)) return
    const props = JSON.parse(el.dataset.bot ?? '{}') as BotProps
    const on = Boolean(props.live) && moving < MAX_LIVE
    if (on) {
      moving++
      el.dataset.live = '1'
    }
    el.replaceChildren()
    const root = createRoot(el, { identifierPrefix: `l${++count}` })
    live.set(el, root)
    flushSync(() => root.render(<Bot {...props} live={on} />))
  })
}
let queued = false
new MutationObserver(() => {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    mount()
  })
}).observe(document.documentElement, { childList: true, subtree: true })

Object.assign(window, { bot, ANIMATED: { own: Object.keys(OWN), ext: Object.keys(EXT) } })
