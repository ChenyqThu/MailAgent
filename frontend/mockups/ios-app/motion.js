// 动效：弹簧、手势、裁切变形。时长和阻尼的取值见 docs/plans/ios-app/visual-motion.md
const $ = (s, r = document) => r.querySelector(s)
const $$ = (s, r = document) => [...r.querySelectorAll(s)]
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const mix = (a, b, p) => a + (b - a) * p

const osReduced = matchMedia('(prefers-reduced-motion: reduce)')
const calm = () => osReduced.matches || S.calm

const PANEL = { r: 0.35, d: 1 }
const FLING = { r: 0.35, d: 0.85 }
const QUICK = { r: 0.25, d: 1 }

/** 弹簧。r 响应时间（秒），d 阻尼比，v 初速度（单位每秒）。随时可以 stop() 后从当前值接着走 */
function spring({ from, to, v = 0, r = 0.35, d = 1, eps = 0.4, on, done }) {
  if (calm()) {
    on(to)
    done?.()
    return { live: false, x: to, v: 0, stop() {} }
  }
  const w = (2 * Math.PI) / r
  let x = from
  let vel = v
  let last = performance.now()
  let raf = 0
  const s = {
    live: true,
    get x() {
      return x
    },
    get v() {
      return vel
    },
    stop() {
      cancelAnimationFrame(raf)
      s.live = false
    }
  }
  const step = (now) => {
    // 按真实时间推进，掉帧时动画不会变慢
    const dt = clamp((now - last) / 1000, 0, 0.25)
    const n = Math.max(1, Math.ceil(dt / 0.004))
    const h = dt / n
    last = now
    for (let i = 0; i < n; i++) {
      vel += (-w * w * (x - to) - 2 * d * w * vel) * h
      x += vel * h
    }
    if (Math.abs(x - to) < eps && Math.abs(vel) < eps * 12) {
      s.live = false
      on(to)
      done?.()
      return
    }
    on(x)
    raf = requestAnimationFrame(step)
  }
  raf = requestAnimationFrame(step)
  return s
}

/** 按松手速度推算会停在哪里 */
const project = (v, rate = 0.99) => ((v / 1000) * rate) / (1 - rate)

/** 越过边界后越拖越慢 */
const rubber = (over, dim) => (over * dim * 0.55) / (dim + 0.55 * Math.abs(over))

let eatUntil = 0
const eatClick = () => (eatUntil = performance.now() + 120)
addEventListener(
  'click',
  (e) => {
    if (performance.now() < eatUntil) {
      e.stopPropagation()
      e.preventDefault()
      eatUntil = 0
    }
  },
  true
)

/** 单轴拖动。先移动 8 像素定方向，方向不符就放手给滚动 */
function drag(el, { axis, when, down, start, move, end, hold }) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button || (when && !when(e))) return
    const x0 = e.clientX
    const y0 = e.clientY
    let active = false
    let ox = 0
    let oy = 0
    let hist = [[e.timeStamp, x0, y0]]
    const timer = hold && setTimeout(() => (off(), eatHold(), hold(e)), 420)
    down?.(e)
    const onMove = (m) => {
      const dx = m.clientX - x0
      const dy = m.clientY - y0
      if (!active) {
        if (Math.hypot(dx, dy) < 8) return
        clearTimeout(timer)
        if ((axis === 'x') !== Math.abs(dx) > Math.abs(dy) || start?.(e, dx, dy) === false)
          return off()
        active = true
        // 只扣掉判定方向用的 8 像素，快速一甩时事件很少，多扣会丢位移
        ox = Math.sign(dx) * 8
        oy = Math.sign(dy) * 8
      }
      hist.push([m.timeStamp, m.clientX, m.clientY])
      while (hist.length > 2 && m.timeStamp - hist[0][0] > 90) hist.shift()
      move(axis === 'x' ? dx - ox : dy - oy, m)
    }
    const onUp = (u) => {
      off()
      if (!active) return
      eatClick()
      const [t, x, y] = hist[0]
      const dt = Math.max(u.timeStamp - t, 8) / 1000
      const still = u.timeStamp - hist[hist.length - 1][0] > 90
      const v =
        still || u.type === 'pointercancel'
          ? 0
          : (axis === 'x' ? u.clientX - x : u.clientY - y) / dt
      end(axis === 'x' ? u.clientX - x0 - ox : u.clientY - y0 - oy, v)
    }
    const off = () => {
      clearTimeout(timer)
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
    }
    addEventListener('pointermove', onMove)
    addEventListener('pointerup', onUp)
    addEventListener('pointercancel', onUp)
  })
}
/** 长按弹出菜单后，松手的那一下不算点击 */
const eatHold = () => addEventListener('pointerup', eatClick, { once: true })

/** el 相对手机屏幕的四边距离，加圆角 */
function edges(el, box = $('#phone')) {
  const a = el.getBoundingClientRect()
  const b = box.getBoundingClientRect()
  const bw = box.clientLeft
  return {
    t: a.top - b.top - bw,
    l: a.left - b.left - bw,
    r: b.right - bw - a.right,
    b: b.bottom - bw - a.bottom,
    rad: Math.min(a.height / 2, 28)
  }
}
/** 从 f 的形状长成整块：p=0 是 f，p=1 是完整元素 */
const clipFrom = (f, p, rad = 0) =>
  p >= 1
    ? 'none'
    : `inset(${mix(f.t, 0, p)}px ${mix(f.r, 0, p)}px ${mix(f.b, 0, p)}px ${mix(f.l, 0, p)}px round ${mix(f.rad, rad, p)}px)`
