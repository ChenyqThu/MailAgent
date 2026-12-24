/**
 * 滚动：带着助手从这一屏走到下一屏，顺便推动视差和每屏的时间。
 *
 * 助手是 position: fixed 的，层级在各屏底色和内容之间，所以能从面板后面探出头。
 * 每一屏用 [data-perch] 标出它停在哪里、多大；标了 data-inside 的屏，它进到面板里面去。滚到附近时它贴着面板走，
 * 离开时先从面板下沿掉出来，再走到下一屏的停靠位。
 */
import { agent } from './agent'
import { calm, clamp } from './motion'

interface Stop {
  name: string
  top: number
  /** 这一屏钉住不动的滚动距离，没有钉住就是 0 */
  pin: number
  x: number
  y: number
  size: number
  /** 面板下沿 */
  floor: number
  /** 文字上沿，助手横穿时要在它上方 */
  ceiling: number
  from: number
  to: number
  /** 助手住在面板里面，不在后面 */
  inside: boolean
}
interface Drift {
  el: HTMLElement
  depth: number
  centre: number
}
interface Clock {
  el: HTMLElement
  top: number
  from: number
  to: number
}

const smooth = (t: number) => t * t * (3 - 2 * t)
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const listeners = new Map<string, (progress: number) => void>()

/** 这一屏钉住期间的进度，0 到 1；没有钉住的屏不会调用 */
export function onProgress(name: string, run: (progress: number) => void) {
  listeners.set(name, run)
}

let stops: Stop[] = []
let drifts: Drift[] = []
let clocks: Clock[] = []
let narrow = false

function measure() {
  const vh = innerHeight
  narrow = innerWidth <= 1000
  const doc = (el: Element) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y + scrollY, w: r.width, h: r.height }
  }
  for (const { el } of drifts) el.style.translate = ''
  // 钉住的内容会跟着滚动往下挪，量的时候先减掉
  const pinShift = (el: Element) => {
    const stick = el.closest<HTMLElement>('[data-stick]')
    if (!stick || getComputedStyle(stick).position !== 'sticky') return 0
    return doc(stick).y - doc(stick.parentElement!).y
  }

  stops = [...document.querySelectorAll<HTMLElement>('[data-scene]')].map((el) => {
    const stick = el.querySelector<HTMLElement>('[data-stick]')
    const pinned = !!stick && getComputedStyle(stick).position === 'sticky'
    const box = doc(el)
    const shift = stick ? pinShift(stick) : 0
    const perch = doc(el.querySelector('[data-perch]')!)
    const panel = doc(el.querySelector('[data-panel]')!)
    const copy = doc(el.querySelector('[data-copy]') ?? el)
    const y = perch.y + perch.h / 2 - shift
    const pin = pinned ? box.h - doc(stick).h : 0
    /** 停靠位滚到屏幕的这个高度时，这一屏算看全了 */
    const inside = 'inside' in el.dataset
    const rest = Number(el.dataset.rest ?? (narrow ? 0.42 : 0.34))
    return {
      name: el.dataset.scene!,
      top: box.y,
      pin,
      x: perch.x + perch.w / 2,
      y,
      size: perch.w,
      floor: Math.min(panel.y + panel.h - shift, box.y + box.h),
      ceiling: copy.y - shift,
      from: inside ? panel.y - vh * 0.42 : (pinned ? box.y : y - vh * rest) - vh * 0.12,
      // 住在里面的，等整个面板快滚走了才离开
      to: inside ? panel.y + panel.h - vh * 0.5 : pinned ? box.y + pin + vh * 0.12 : y - vh * 0.16,
      inside,
    }
  })
  // 两屏挨得太近时，留出至少四分之一屏给它走路
  stops.forEach((stop, i) => {
    if (!i) return
    const before = stops[i - 1]
    stop.from = Math.max(stop.from, before.to + vh * 0.25)
    stop.to = Math.max(stop.to, stop.from)
  })
  stops[0].from = -Infinity
  stops[0].to = Math.max(stops[0].to, vh * 0.08)
  stops[stops.length - 1].to = Infinity

  drifts = [...document.querySelectorAll<HTMLElement>('[data-depth]')].map((el) => {
    const box = doc(el)
    // 首屏的内容从页面顶端开始漂，一打开就要在原位
    const centre = el.closest('[data-hero]') ? vh / 2 : box.y - pinShift(el) + box.h / 2
    return { el, depth: Number(el.dataset.depth) * (narrow ? 0.4 : 1), centre }
  })
  clocks = [...document.querySelectorAll<HTMLElement>('[data-clock]')].map((el) => {
    const [from, to] = el.dataset.clock!.split(' ').map(Number)
    return { el, from, to, top: doc(el).y - pinShift(el) }
  })

  const natural = Math.max(...stops.map((s) => s.size))
  if (natural !== size) {
    size = natural
    agent.button.style.width = agent.button.style.height = `${size}px`
    agent.button.style.margin = `${-size / 2}px`
  }
}

/** 滚到 s 时助手应该在屏幕上的哪里、多大 */
function place(s: number) {
  const vh = innerHeight
  const perchY = (stop: Stop) => stop.y + clamp(s - stop.top, 0, stop.pin)
  const i = Math.max(0, stops.findIndex((stop) => s < stop.to))
  const b = stops[i]
  if (s >= b.from) return { x: b.x, y: perchY(b) - s, size: b.size, name: b.name, walking: false, front: b.inside }

  const a = stops[i - 1]
  const t = (s - a.to) / (b.from - a.to)
  const aY = a.y + a.pin
  // 在面板里面时可能缩得很小，走在路上按平时的大小
  const small = Math.min(a.inside ? Infinity : a.size, b.inside ? Infinity : b.size, narrow ? 96 : 210)
  const outY = Math.max(aY, a.floor + a.pin + Math.min(Math.max(a.size, small), 200) * 0.42)
  // 前三分之一从面板下沿掉出来，后三分之二走到下一屏
  const y = t < 0.34 ? mix(aY, outY, smooth(t / 0.34)) : mix(outY, b.y, smooth((t - 0.34) / 0.66))
  const mid = 0.5
  const scale =
    t < mid ? mix(a.size, small, smooth(clamp(t / 0.34, 0, 1))) : mix(small, b.size, smooth(clamp((t - 0.62) / 0.38, 0, 1)))
  let x: number
  if (narrow) {
    // 窄屏的文字占满整行，它贴着屏幕右边探出一点，让出文字
    const edge = innerWidth + small * 0.26
    x = t < 0.5 ? mix(a.x, edge, smooth(clamp((t - 0.12) / 0.26, 0, 1))) : mix(edge, b.x, smooth(clamp((t - 0.74) / 0.26, 0, 1)))
  } else {
    const start = a.floor + a.pin + small * 0.2
    const end = Math.max(start + 80, Math.min(b.ceiling - small * 0.6, b.y))
    x = mix(a.x, b.x, smooth(clamp((y - start) / (end - start), 0, 1)))
  }
  const top = small * 0.3
  return { x, y: clamp(y - s, top, vh - top), size: scale, name: b.name, walking: t < 0.86, front: t < 0.5 ? a.inside : b.inside && t > 0.58 }
}

/** 停靠位在同一屏里换了地方：不瞬移，跳过去 */
let leap = { name: '', x: 0, y: 0, size: 0, begin: 0 }
const LEAP_MS = 520
export function hop(move: () => void) {
  const before = stops.find((stop) => stop.name === current)
  move()
  if (calm || !stops.length) return
  measure()
  const after = stops.find((stop) => stop.name === current)
  if (!before || !after) return
  leap = { name: current, x: before.x - after.x, y: before.y - after.y, size: before.size - after.size, begin: performance.now() }
}

let size = 0
let at = { x: 0, y: 0, size: 0 }
let lean = 0
let last = 0
let current = ''
let front = false
const tip = document.querySelector<HTMLElement>('[data-tip]')!
const LAG = 54

function frame(now: number) {
  requestAnimationFrame(frame)
  const dt = Math.min(48, now - last)
  last = now
  const s = scrollY
  const want = place(s)
  const t = clamp((now - leap.begin) / LEAP_MS, 0, 1)
  if (t < 1 && !want.walking && want.name === leap.name) {
    const left = (1 - t) ** 3
    want.x += leap.x * left
    want.y += leap.y * left - Math.sin(Math.PI * t) * Math.min(56, Math.hypot(leap.x, leap.y) * 0.2)
    want.size += leap.size * left
  }
  const ease = 1 - Math.exp(-dt / 62)
  const before = at.x
  at.x = mix(at.x, want.x, ease)
  // 滚得快时它会慢半拍，像被面板带着走；慢太多就和面板脱开了
  const lag = want.front && !want.walking ? want.size * 0.12 : LAG
  at.y = clamp(mix(at.y, want.y, ease), want.y - lag, want.y + lag)
  at.size = mix(at.size, want.size, ease)
  lean = mix(lean, clamp((at.x - before) * 1.6, -16, 16), 0.18)

  const k = at.size / size
  const stretch = clamp((want.y - at.y) / 900, -0.05, 0.05)
  agent.button.style.transform = `translate3d(${at.x.toFixed(1)}px,${at.y.toFixed(1)}px,0) rotate(${lean.toFixed(2)}deg) scale(${(k * (1 - Math.abs(stretch))).toFixed(4)},${(k * (1 + Math.abs(stretch))).toFixed(4)})`
  // 气泡放在右肩上；右边放不下就贴在额头上，不去挡旁边的字
  const reach = at.size * 0.36
  const fits = at.x + reach + tip.offsetWidth < innerWidth - 12
  tip.style.transform = `translate(${(fits ? at.x + reach : at.x - tip.offsetWidth / 2).toFixed(1)}px,${(at.y - at.size * (fits ? 0.44 : 0.36)).toFixed(1)}px)`
  tip.toggleAttribute('data-away', want.walking)

  if (want.front !== front) {
    front = want.front
    agent.button.toggleAttribute('data-front', front)
  }
  const home = want.walking ? '' : want.name
  if (home !== document.documentElement.dataset.at) document.documentElement.dataset.at = home
  if (!want.walking && want.name !== current) {
    current = want.name
    agent.enter(current)
  }
  agent.tick(now, at)

  const vh = innerHeight
  for (const { el, depth, centre } of drifts) {
    const off = centre - s - vh / 2
    if (Math.abs(off) < vh * 1.4) el.style.translate = `0 ${(off * depth).toFixed(1)}px`
  }
  for (const { el, top, from, to } of clocks) {
    const t = clamp((s + vh * 0.96 - top) / (vh * 0.46), 0, 1)
    const minutes = Math.round(mix(from, to, smooth(t)) / 5) * 5
    const text = `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    if (el.textContent !== text) el.textContent = text
  }
  for (const stop of stops) {
    if (stop.pin) listeners.get(stop.name)?.(clamp((s - stop.top) / stop.pin, 0, 1))
  }
}

export function startFollowing() {
  if (calm) return
  measure()
  at = { ...place(scrollY) }
  last = performance.now()
  // 字体换上来、窗口变宽、语言栏展开都会让各屏挪位置
  new ResizeObserver(measure).observe(document.querySelector('main')!)
  addEventListener('resize', measure)
  document.documentElement.classList.add('follow')
  requestAnimationFrame(frame)
}
