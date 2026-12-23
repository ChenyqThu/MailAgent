// 助手：常驻的条，和从条长成的整页对话
const ask = { p: 0, from: null, s: null, run: 0, busy: '', note: '', ctx: null, items: 0 }

function renderBar() {
  const end = ask.busy
    ? `<button class="end stop" data-a="askStop" aria-label="停止">${ic('square', 14, 6)}</button>`
    : `<button class="end" data-a="mic" aria-label="语音输入">${ic('mic', 21)}</button>`
  $('#bar').innerHTML =
    `<div class="barin">${bot(28, ask.busy ? 'think' : ask.note ? 'wink' : '')}<button class="cut" data-a="ask" style="height:100%">${ask.busy ? ask.busy + '…' : ask.note || '问助手…'}</button>${end}</div>`
}
function buildAsk() {
  $('#ask').innerHTML = `<div id="afull">
    <div class="ahd"><button class="gb glass" data-a="hist" aria-label="历史对话">${ic('history', 21)}</button><b>助手</b><button class="gb glass" data-a="askClose" aria-label="收起">${ic('chevron-down', 24, 2.2)}</button></div>
    <div id="alog"></div>
    <button id="latest" class="glass" data-a="latest" hidden>${ic('arrow-down', 16, 2.4)}回到最新</button>
    <div id="comp"><div id="ctx"></div><div class="field glass">${bot(28)}<textarea id="askq" rows="1" placeholder="问助手…" aria-label="问助手"></textarea><button class="send" id="askgo" data-a="askSend" disabled aria-label="发送">${ic('arrow-up', 21, 2.4)}</button></div></div>
  </div>`
  const q = $('#askq')
  q.addEventListener('input', () => {
    q.style.height = '40px'
    q.style.height = Math.min(q.scrollHeight, 120) + 'px'
    $('#askgo').disabled = !q.value.trim() && !ask.busy
  })
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      ACT.askSend()
    }
  })
  let base = 1
  const D = () => H() * 0.8
  const opts = {
    axis: 'y',
    start: () => (ask.s?.stop(), (base = ask.p), true),
    move: (d) => askSet(clamp(base - d / D())),
    // 甩得够快就按方向走，慢放才看停在哪里
    end: (d, v) => askTo((Math.abs(v) > 450 ? v < 0 : ask.p > 0.4) ? 1 : 0, -v / D())
  }
  drag($('.ahd'), opts)
  drag($('#bar'), {
    ...opts,
    start: (e, dx, dy) => {
      if (dy > 0 && ask.p === 0) return false
      if (ask.p === 0) prepAsk($('#bar'))
      return opts.start()
    }
  })
  $('#alog').addEventListener(
    'scroll',
    () => ($('#latest').hidden = atEnd() || $('#alog').classList.contains('start'))
  )
}
const atEnd = () => {
  const l = $('#alog')
  return l.scrollHeight - l.scrollTop - l.clientHeight < 60
}
/** p=0 是条的形状，p=1 是整页。输入框从条的位置一路移到底部 */
function askSet(p) {
  ask.p = p
  const el = $('#ask')
  const f = ask.from
  el.style.visibility = p > 0 ? 'visible' : 'hidden'
  el.style.clipPath = clipFrom(f, p, 0)
  $('#comp').style.transform = `translateY(${-(f.b - ask.sb) * (1 - p)}px)`
  $('#ctx').style.opacity =
    $('#alog').style.opacity =
    $('.ahd').style.opacity =
      clamp((p - 0.2) / 0.5)
  $('#dim').style.opacity = 0.3 * clamp(p)
  if (ask.src === $('#bar')) $('#bar').style.opacity = p > 0.02 ? 0 : ''
}
function askTo(to, v = 0) {
  ask.s?.stop()
  ask.s = spring({
    from: ask.p,
    to,
    v,
    ...PANEL,
    eps: 0.003,
    on: (p) => askSet(clamp(p)),
    done: () => to === 0 && ($('#askq').blur(), renderBar())
  })
}
function ctxNow() {
  const p = P[P.length - 1]
  if (p?.mail) return { mail: p.mail, t: mail(p.mail).sub }
  if (p?.team) return { team: p.team, t: team(p.team).name }
  return {
    tab: S.tab,
    t: { today: '今天', mail: '收件箱', teams: 'Teams', cal: '今天的日程', search: '搜索' }[S.tab]
  }
}
function prepAsk(src, ctx) {
  ask.src = src
  ask.from = edges(src)
  ask.sb = parseFloat(getComputedStyle($('#comp')).bottom) || 20
  ask.ctx = ctx || ctxNow()
  ask.note = ''
  $('#ctx').innerHTML =
    `<div class="ctx glass"><span class="cut">正在看：${esc(ask.ctx.t)}</span><button data-a="ctxOff" aria-label="不带上这个内容">${ic('x', 15, 2.4)}</button></div>`
  if (!ask.items) renderStart()
}
function openAsk(src, ctx) {
  if (ask.p === 0) prepAsk(src, ctx)
  askTo(1)
}
function renderStart() {
  const sug = ask.ctx?.mail
    ? ['这封邮件要我做什么', '理一下这件事的来龙去脉', '帮我起草回复']
    : ask.ctx?.team
      ? ['这里在说什么', '帮我起草回复']
      : ask.ctx?.tab === 'cal'
        ? ['下午能空出一小时吗', '今天最要紧的是什么']
        : ['今天最要紧的是什么', '下午能空出一小时吗', '理一下供应商合同的来龙去脉']
  $('#alog').className = 'start'
  $('#alog').innerHTML =
    `${bot(64)}<p style="font-size:24px;line-height:32px;font-weight:700;margin:16px 0 14px">想问什么，或者要办什么事？</p>${sug.map((s) => `<button class="sug" data-a="sug" data-v="${s}">${s}${ic('arrow-up', 18)}</button>`).join('')}`
}
ACT.ask = () => openAsk($('#bar'))
ACT.askHere = (v, el) => openAsk(el)
ACT.askClose = () => askTo(0)
ACT.ctxOff = () => {
  ask.ctx = null
  $('#ctx').innerHTML = ''
  if (!ask.items) renderStart()
}
ACT.latest = () => $('#alog').scrollTo({ top: 1e6, behavior: calm() ? 'auto' : 'smooth' })
ACT.mic = () => toast('网页不能录音，真机上按一下就能说', { icon: 'mic' })
ACT.sug = (v) => runAsk(v)
ACT.askSend = () => {
  if (ask.busy) return ACT.askStop()
  const q = $('#askq').value.trim()
  if (!q) return
  $('#askq').value = ''
  $('#askq').style.height = '40px'
  runAsk(q)
}
ACT.askStop = () => {
  ask.run++
  setBusy('')
  $('.stp.live')?.remove()
  add('<div class="stp">已停止</div>')
}
function setBusy(t) {
  ask.busy = t
  const b = $('#askgo')
  b.disabled = !t && !$('#askq').value.trim()
  b.innerHTML = t ? ic('square', 13, 6) : ic('arrow-up', 21, 2.4)
  b.setAttribute('aria-label', t ? '停止' : '发送')
  renderBar()
}
function add(html, follow) {
  const l = $('#alog')
  const stick = follow || atEnd()
  l.insertAdjacentHTML('beforeend', html)
  if (stick) l.scrollTop = l.scrollHeight
  else $('#latest').hidden = false
}
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
function answerFor(q) {
  const m = ask.ctx?.mail && mail(ask.ctx.mail)
  const c = ask.ctx?.team && team(ask.ctx.team)
  if (c)
    return /起草|回复/.test(q) && c.draft
      ? {
          step: ['正在读这个会话'],
          did: `读了 ${c.msgs.length} 条消息`,
          out: ['写好了，先放在输入框里，发之前看一眼：', c.draft],
          src: [],
          fill: c.id
        }
      : {
          step: ['正在读这个会话'],
          did: `读了 ${c.msgs.length} 条消息`,
          out: [
            c.dig || '最近只有几句日常往来。',
            c.wait ? `在等你的是：${c.wait}。` : '没有在等你回的。'
          ],
          src: []
        }
  if (/起草|回复/.test(q) && m)
    return {
      step: ['正在读这个会话', '正在看以前怎么回这个人'],
      did: '读了这个会话和以前的 6 封回信',
      out: ['写好了，语气按你以前回 ' + m.from + ' 的习惯：', m.draft],
      src: [],
      go: ['reply:' + m.id, '打开改一改']
    }
  if (/做什么/.test(q) && m)
    return {
      step: ['正在读这封邮件'],
      did: '读了这个会话',
      out: [
        m.dig,
        needs(m)
          ? `需要你做的是：${m.act.replace('需要', '')}。草稿已经写好，可以直接改。`
          : '不需要你做什么，知道就行。'
      ],
      src: [m.id],
      go: needs(m) ? ['reply:' + m.id, '看写好的回复'] : null
    }
  if (/来龙去脉/.test(q))
    return !m || m.id === 'm4'
      ? ANSWERS['理一下这件事的来龙去脉']
      : {
          step: ['正在读往来邮件'],
          did: `读了 ${(m.old?.length || 0) + 1} 封邮件`,
          out: [m.dig],
          src: [m.id]
        }
  if (/要紧|重要|优先/.test(q)) return ANSWERS['今天最要紧的是什么']
  if (/空|小时|下午|日程/.test(q)) return ANSWERS['下午能空出一小时吗']
  return {
    step: ['正在想'],
    did: '',
    out: [
      '这是原型，只准备了几个问题的回答。可以试试「今天最要紧的是什么」，或者打开合同那封邮件再问。'
    ],
    src: []
  }
}
async function runAsk(q) {
  const me = ++ask.run
  const live = () => me === ask.run
  const l = $('#alog')
  if (l.classList.contains('start')) {
    l.className = ''
    l.innerHTML = ''
  }
  ask.items++
  const a = answerFor(q)
  add(`<div class="q fade">${esc(q)}</div>`, true)
  if (S.off) {
    add(`<div class="stp">${ic('wifi-off', 18)}Mac 不在线，助手现在用不了。上线后会接着做。</div>`)
    return
  }
  add(`<div class="stp live">${bot(24, 'think')}<span></span></div>`)
  for (const s of a.step) {
    $('.stp.live span').textContent = s
    setBusy(s)
    await wait(1100)
    if (!live()) return
  }
  $('.stp.live').outerHTML = a.did ? `<div class="stp">${ic('check', 17)}${a.did}</div>` : ''
  add('<div class="a"></div>')
  for (const p of a.out) {
    const box = $$('#alog .a').pop()
    const stick = atEnd()
    box.insertAdjacentHTML('beforeend', `<p class="fade" style="white-space:pre-line">${md(p)}</p>`)
    if (stick) l.scrollTop = l.scrollHeight
    else $('#latest').hidden = false
    setBusy('正在写回答')
    await wait(650)
    if (!live()) return
  }
  if (a.src.length)
    add(
      `<div class="srcs fade">${a.src.map((i) => `<button data-a="openFrom" data-v="${i}">${ic('mail', 16)}<span class="cut">${esc(mail(i).sub)}</span></button>`).join('')}</div>`
    )
  if (a.go)
    add(
      `<button class="btn fade" data-a="goReply" data-v="${a.go[0].split(':')[1]}">${ic('reply', 19)}${a.go[1]}</button>`
    )
  if (a.fill) teamFill(a.fill)
  if (ask.p < 0.5) ask.note = `做好了：${q}`
  setBusy('')
}
ACT.openFrom = (id) => {
  askTo(0)
  if (P[P.length - 1]?.mail !== id) openThread(id)
}
ACT.goReply = (id) => openReply(id)
