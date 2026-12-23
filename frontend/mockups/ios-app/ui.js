// 外壳：图标、头像、点击分发、标签、推页、半屏面板、撤销条、可滑动的邮件行
const S = {
  tab: 'today',
  last: 'today',
  filter: 'need',
  deck: ['d1', 'd2', 'd3'],
  calm: false,
  off: false,
  soon: false,
  tf: 'wait',
  push: { mail: 1, appr: 1, team: 1, meet: 1, night: 1, face: 1 },
  rsvp: {}
}
const P = [] // 推进来的页面
const ACT = {}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const ic = (n, s = 22, w = 1.9) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`
const EYE = 'M-9.3-11.3a9.3 9.3 0 0 1 18.6 0v22.6a9.3 9.3 0 0 1-18.6 0z'
/** 官方助手形象（圆形、橙色），图形从 @meowsora/bloub 的静态帧导出 */
const bot = (s = 28, st = '') =>
  st === 'think'
    ? `<svg class="think" width="${s}" height="${s}" viewBox="-110 -110 220 220" aria-hidden="true">${[-62, 0, 62].map((x) => `<circle cx="${x}" cy="0" r="24" fill="var(--bot)"/>`).join('')}</svg>`
    : `<svg width="${s}" height="${s}" viewBox="-110 -110 220 220" aria-hidden="true"><circle r="100" fill="var(--bot)"/>${
        st === 'wink'
          ? '<g fill="var(--canvas)"><path d="M-11.8-11.4a11.8 11.8 0 0 1 23.6 0v22.8a11.8 11.8 0 0 1-23.6 0z" transform="matrix(.936 .075 -.118 .987 -33 -13.7)"/><rect x="-22" y="-5" width="44" height="10" rx="5" transform="matrix(.968 .138 -.118 .987 22.5 -7.5)"/></g>'
          : `<g fill="var(--canvas)"><path d="${EYE}" transform="matrix(.979 -.203 .202 .969 -2.4 -13.6)"/><path d="${EYE}" transform="matrix(.853 -.103 .202 .969 48.3 -22.1)"/></g>`
      }</svg>`
const av = (n, s = 40) =>
  PEOPLE[n]
    ? `<span class="av" style="--h:${PEOPLE[n].h};width:${s}px;height:${s}px;font-size:${s * 0.4}px" aria-hidden="true">${n[0]}</span>`
    : `<span class="av sys" style="width:${s}px;height:${s}px;font-size:${s * 0.4}px" aria-hidden="true">${n === '我' ? '我' : ic('bell', s * 0.5)}</span>`
const mail = (id) => MAILS.find((m) => m.id === id)
const NEED = ['需要回复', '需要决定', '需要审阅', '需要会议']
const needs = (m) => NEED.includes(m.act) && !m.gone && !m.sent
const hm = (h) => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`
const W = () => $('#phone').clientWidth
const H = () => $('#phone').clientHeight

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-a]')
  if (a) ACT[a.dataset.a]?.(a.dataset.v, a, e)
})

// ── 底部导航 ─────────────────────────────────────────
const TABS = [
  ['today', '今日', 'sun'],
  ['mail', '邮件', 'mail'],
  ['teams', 'Teams', 'messages-square'],
  ['cal', '日历', 'calendar']
]
function renderChrome() {
  $('#chrome').innerHTML = `
    <div id="tabs" class="glass" role="tablist">${TABS.map(([id, n, i]) => `<button role="tab" data-a="tab" data-v="${id}" aria-label="${n}">${ic(i, 23)}<span>${n}</span></button>`).join('')}</div>
    <div id="sbtn" class="glass"><button class="sopen" data-a="tab" data-v="search" aria-label="搜索">${ic('search', 22, 2.1)}</button><input id="sq" placeholder="邮件、Teams、附件、人、事项" aria-label="搜索" tabindex="-1" autocomplete="off" enterkeyhint="search" /><button class="clr" data-a="sclr" aria-label="清空" hidden>${ic('x', 18)}</button></div>
    <div id="bar" class="glass"></div>`
  $('#sq').addEventListener('input', () => renderSearch())
}
function setTab(t) {
  if (t !== 'search') S.last = t
  S.tab = t
  for (const v of ['today', 'mail', 'teams', 'cal', 'search']) $('#v-' + v).hidden = v !== t
  const c = $('#chrome')
  c.className = t === 'search' ? 'srch' : ''
  $('#phone').classList.toggle('mini-on', t === 'search')
  $$('#tabs button').forEach((b) => {
    b.setAttribute('aria-selected', b.dataset.v === t)
    b.classList.toggle('last', b.dataset.v === S.last)
  })
  $('#sq').tabIndex = t === 'search' ? 0 : -1
  $('#pill').hidden = !(t === 'mail' && S.fresh)
  RENDER[t]()
  onScroll($('#v-' + t))
}
ACT.tab = (t) => {
  const mini = $('#chrome').classList.contains('mini')
  if (mini && t !== 'search') return setMini(false)
  if (t === S.tab) {
    const v = $(t === 'cal' ? '#ag' : '#v-' + t)
    return v.scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' })
  }
  setTab(t)
  if (t === 'search') $('#sq').focus({ preventScroll: true })
  else $('#sq').blur()
}
function setMini(on) {
  if (S.tab === 'search') return
  $('#chrome').classList.toggle('mini', on)
  $('#phone').classList.toggle('mini-on', on)
}
let lastY = 0
function onScroll(v) {
  const y = v.scrollTop
  $('#nav .mini')?.classList.toggle('on', y > 46 && v.id !== 'v-cal')
  $('#pill').classList.toggle('low', y > 46)
  const end = y + v.clientHeight > v.scrollHeight - 24
  if (y < 30) setMini(false)
  else if (y - lastY > 6 && !end) setMini(true)
  else if (lastY - y > 10) setMini(false)
  lastY = y
}

// ── 推页，右滑返回 ───────────────────────────────────
function place(p, x) {
  p.x = x
  const q = 1 - x / W()
  p.el.style.transform = `translateX(${x}px)`
  p.shade.style.opacity = 0.16 * q
  p.under.style.transform = `translateX(${-0.28 * W() * q}px)`
}
function push(html, opt = {}) {
  const el = document.createElement('section')
  const shade = document.createElement('div')
  el.className = 'page'
  shade.className = 'shade'
  el.innerHTML = html
  const p = { el, shade, under: P.length ? P[P.length - 1].el : $('#root'), ...opt }
  $('#stack').append(shade, el)
  P.push(p)
  $('#phone').classList.add('pushed')
  place(p, W())
  if (calm()) el.classList.add('fade')
  p.s = spring({ from: W(), to: 0, ...PANEL, on: (x) => place(p, x) })
  let base = 0
  drag(el, {
    axis: 'x',
    when: (e) => !e.target.closest('.hs,textarea,input,.tool') && p === P[P.length - 1],
    start: (e, dx) => {
      if (dx < 0 && !p.s.live) return false
      p.s.stop()
      base = p.x
    },
    move: (d) => place(p, Math.max(0, base + d)),
    end: (d, v) =>
      p.x + project(v) > W() / 2
        ? pop(v)
        : (p.s = spring({ from: p.x, to: 0, v, ...PANEL, on: (x) => place(p, Math.max(0, x)) }))
  })
  return p
}
function pop(v = 0) {
  const p = P.pop()
  if (!p) return
  $('#phone').classList.toggle('pushed', P.length > 0)
  p.el.style.pointerEvents = 'none'
  p.s?.stop()
  p.s = spring({
    from: p.x,
    to: W(),
    v: Math.max(v, 0),
    ...PANEL,
    on: (x) => place(p, Math.min(x, W())),
    done: () => {
      p.under.style.transform = ''
      p.el.remove()
      p.shade.remove()
    }
  })
  RENDER[S.tab]()
}
const popAll = () => {
  while (P.length) {
    const p = P.pop()
    p.s?.stop()
    p.under.style.transform = ''
    p.el.remove()
    p.shade.remove()
  }
  $('#phone').classList.remove('pushed')
}
ACT.back = () => pop()
const backBtn = `<button class="gb glass" data-a="back" aria-label="返回">${ic('chevron-left', 24, 2.2)}</button>`

// ── 半屏面板 ─────────────────────────────────────────
const SH = []
function sheet({ head, body, foot = '', dets = ['auto'], from, onClose }) {
  const veil = document.createElement('div')
  const el = document.createElement('section')
  veil.className = 'veil'
  veil.dataset.a = 'sheetClose'
  el.className = 'sheet'
  el.setAttribute('role', 'dialog')
  el.innerHTML = `<div class="shd"><i class="grab"></i>${head}</div><div class="sbd">${body}</div>${foot ? `<div class="sft">${foot}</div>` : ''}`
  $('#sheets').append(veil, el)
  const max = H() - (parseFloat(getComputedStyle($('#nav')).top) || 20) - 8
  const auto = Math.min(el.offsetHeight + (foot ? 0 : 20), max)
  const D = dets.map((d) => (d === 'auto' ? auto : Math.min(H() * d, max)))
  const s = { el, veil, h: 0, onClose }
  const set = (h) => {
    s.h = h
    el.style.height = Math.max(h, D[0]) + 'px'
    el.style.transform = `translateY(${Math.max(0, D[0] - h)}px)`
    veil.style.opacity = 0.34 * clamp(h / D[0])
  }
  const to = (h, v = 0) => {
    s.s?.stop()
    s.s = spring({ from: s.h, to: h, v, ...PANEL, on: set })
  }
  s.to = (i) => to(D[i])
  s.close = (v = 0, into) => {
    const i = SH.indexOf(s)
    if (i < 0) return
    SH.splice(i, 1)
    el.style.pointerEvents = veil.style.pointerEvents = 'none'
    s.s?.stop()
    const gone = () => (el.remove(), veil.remove())
    onClose?.()
    if (into && !calm()) {
      const f = edges(into, el)
      const h0 = s.h
      spring({
        from: 1,
        to: 0,
        ...PANEL,
        eps: 0.004,
        on: (p) => (
          (el.style.clipPath = clipFrom(f, Math.max(p, 0), 32)),
          (el.style.opacity = clamp(p * 3)),
          (veil.style.opacity = 0.34 * clamp(p))
        ),
        done: gone
      })
      s.h = h0
    } else spring({ from: s.h, to: 0, v, ...PANEL, on: set, done: gone })
  }
  let base = 0
  drag($('.shd', el), {
    axis: 'y',
    when: (e) => !e.target.closest('input,textarea'),
    start: () => (s.s?.stop(), (base = s.h), true),
    move: (d) => {
      const top = D[D.length - 1]
      const h = base - d
      set(h > top ? top + rubber(h - top, 120) : h)
    },
    end: (d, v) => {
      const aim = s.h - project(v)
      const near = [0, ...D].reduce((a, b) => (Math.abs(b - aim) < Math.abs(a - aim) ? b : a))
      near ? to(near, -v) : s.close(-v)
    }
  })
  if (from && !calm()) {
    set(D[0])
    const f = edges(from, el)
    veil.style.opacity = 0
    const kids = [...el.children]
    s.s = spring({
      from: 0,
      to: 1,
      ...PANEL,
      eps: 0.004,
      on: (p) => {
        el.style.clipPath = clipFrom(f, p, 32)
        veil.style.opacity = 0.34 * clamp(p)
        kids.forEach((k) => (k.style.opacity = clamp((p - 0.15) / 0.5)))
      },
      done: () => ((el.style.clipPath = ''), kids.forEach((k) => (k.style.opacity = '')))
    })
  } else {
    set(0)
    to(D[0])
  }
  SH.push(s)
  return s
}
const topSheet = () => SH[SH.length - 1]
ACT.sheetClose = () => topSheet()?.close()

// ── 撤销条 ───────────────────────────────────────────
let T = null
/** 提示写明撤的是什么。没有 undo 时只是一句短提示 */
function toast(text, { ms = 8000, undo, commit, icon = 'check' } = {}) {
  flush()
  const r = undo
    ? `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" opacity=".25"/><circle cx="10" cy="10" r="8" style="animation-duration:${ms}ms"/></svg>`
    : ic(icon, 20)
  $('#toast').innerHTML =
    `<div class="undo">${r}<span class="grow cut">${esc(text)}</span>${undo ? '<button data-a="undo">撤销</button>' : ''}</div>`
  const el = $('#toast').firstChild
  const y = (v) => (el.style.transform = `translateY(${v}px)`)
  y(calm() ? 0 : 70)
  spring({ from: 70, to: 0, ...PANEL, on: y })
  const mine = { undo, commit, el }
  mine.timer = setTimeout(() => T === mine && flush(), undo ? ms : 2600)
  T = mine
  return el
}
function flush(run = true) {
  if (!T) return
  const t = T
  T = null
  clearTimeout(t.timer)
  if (run) t.commit?.()
  spring({
    from: 0,
    to: 90,
    ...QUICK,
    on: (v) => ((t.el.style.transform = `translateY(${v}px)`), (t.el.style.opacity = 1 - v / 90)),
    done: () => t.el.remove()
  })
}
ACT.undo = () => {
  const t = T
  flush(false)
  t?.undo()
}

// ── 邮件行：右滑处理完，左滑归档，长按出菜单 ─────────
const rowHtml = (m) => `
  <div class="row" data-id="${m.id}">
    <div class="rbg"><span>${ic('circle-check', 26)}处理完</span><span>${ic('archive', 26)}归档</span></div>
    <button class="rfg" data-a="open" data-v="${m.id}">
      ${m.un ? '<i class="dot"></i>' : ''}
      <span><b class="cut">${esc(m.from)}</b>${m.fl ? `<span style="color:var(--accent)">${ic('flag', 14, 2.4)}</span>` : ''}<time>${m.at}</time></span>
      <div class="sub cut">${esc(m.sub)}</div>
      <div class="sum">${m.sum}</div>
      <span class="meta"><span class="p${m.pri}">${m.pri}</span>· ${m.sent ? (m.wait ? '等 Mac 上线后发出' : '已回复') : m.act}${m.att ? ` · ${ic('paperclip', 13)}${m.att.length}` : ''}</span>
    </button>
  </div>`
function bindRows(root) {
  $$('.rfg', root).forEach((fg) => {
    const row = fg.parentElement
    const bg = $('.rbg', row)
    const id = row.dataset.id
    let x = 0
    let base = 0
    let s
    const set = (v) => {
      x = v
      fg.style.transform = v ? `translateX(${v}px)` : ''
      bg.style.visibility = v ? 'visible' : ''
      bg.style.setProperty('--rc', v > 0 ? '#2e7a4e' : '#6b6f79')
      bg.children[0].style.opacity = v > 0 ? 1 : 0
      bg.children[1].style.opacity = v < 0 ? 1 : 0
      bg.classList.toggle('armed', Math.abs(v) > 92)
    }
    drag(fg, {
      axis: 'x',
      start: () => (s?.stop(), (base = x), true),
      move: (d) => set(base + d),
      end: (d, v) => {
        const go =
          Math.abs(x) > 92
            ? Math.sign(v || x) === Math.sign(x) || Math.abs(v) < 300
            : Math.abs(x) > 40 && Math.abs(x + project(v)) > 180 && Math.sign(v) === Math.sign(x)
        if (!go) return (s = spring({ from: x, to: 0, v, ...FLING, on: set }))
        const kind = x > 0 ? 'done' : 'arch'
        spring({
          from: x,
          to: Math.sign(x) * (W() + 20),
          v,
          ...FLING,
          eps: 14,
          on: set,
          done: () => fold(row, () => finish(id, kind))
        })
      },
      hold: () => openMenu(id, row)
    })
  })
}
const fold = (row, then) => {
  const h = row.offsetHeight
  spring({
    from: h,
    to: 0,
    ...QUICK,
    on: (v) => (row.style.height = Math.max(v, 0) + 'px'),
    done: then
  })
}
const unfold = (id) => {
  const row = $(`.view:not([hidden]) .row[data-id="${id}"]`)
  if (!row) return
  const h = row.offsetHeight
  spring({
    from: 0,
    to: h,
    ...QUICK,
    on: (v) => (row.style.height = Math.max(v, 0) + 'px'),
    done: () => (row.style.height = '')
  })
}
function finish(id, kind) {
  const m = mail(id)
  const was = { gone: m.gone, act: m.act, un: m.un }
  const deck = [...S.deck]
  S.deck = S.deck.filter((d) => DECKS.find((x) => x.id === d).mail !== id)
  m.un = 0
  if (kind === 'arch') m.gone = 'arch'
  else m.act = '已完结'
  RENDER[S.tab]()
  toast(kind === 'arch' ? `已归档「${m.sub}」` : `已处理完「${m.sub}」`, {
    undo: () => {
      Object.assign(m, was)
      S.deck = deck
      RENDER[S.tab]()
      unfold(id)
    }
  })
}
function openMenu(id, row) {
  const m = mail(id)
  $('#menu').hidden = false
  $('#menu').innerHTML =
    `<div class="pv"><div class="flex">${av(m.from)}<div class="grow"><b>${esc(m.from)}</b><div class="xs f3">${m.at}</div></div></div><p style="font-weight:600;margin:12px 0 6px">${esc(m.sub)}</p><p class="s f2">${m.dig}</p></div>
    <div class="ml">${[
      ['reply', '回复', 'reply'],
      ['flag', m.fl ? '取消标旗' : '标旗', 'flag'],
      ['seen', m.un ? '标为已读' : '标为未读', 'mail-open'],
      ['fin', '处理完', 'circle-check', 'done'],
      ['fin', '归档', 'archive', 'arch'],
      ['askOn', '问助手', 'message-square-more']
    ]
      .map(
        ([a, t, i, k]) =>
          `<button data-a="mi" data-v="${a}:${id}:${k || ''}">${t}${ic(i, 20)}</button>`
      )
      .join('')}</div>`
}
$('#menu').addEventListener('click', () => ($('#menu').hidden = true))
ACT.mi = (v) => {
  const [a, id, k] = v.split(':')
  const m = mail(id)
  if (a === 'reply') openReply(id)
  if (a === 'flag') m.fl = m.fl ? 0 : 1
  if (a === 'seen') m.un = m.un ? 0 : 1
  if (a === 'fin') return finish(id, k)
  if (a === 'askOn') openAsk($('#bar'), { mail: id, t: m.sub })
  RENDER[S.tab]()
}
