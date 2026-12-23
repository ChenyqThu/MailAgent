// 启动、不同情况的切换、锁屏、宽屏旁边的说明
const FRESH = JSON.stringify({ MAILS, NEW_MAILS, TEAMS })

function setDemo(k, on) {
  S[k] = on
  if (k === 'calm') document.body.classList.toggle('calm', on)
  if (k === 'off') $('#root').classList.toggle('off', on)
  RENDER[S.tab]()
  renderNote()
}
ACT.demo = (k) => {
  if (k === 'new') {
    if (!NEW_MAILS.length) return toast('新邮件已经在列表里了', { icon: 'mail' })
    popAll()
    S.fresh = true
    $('#pill').textContent = `${NEW_MAILS.length} 封新邮件`
    setTab('mail')
  }
  if (k === 'lock') openLock()
  if (k === 'setup') openSetup()
  if (k === 'clear') {
    popAll()
    S.deck = []
    TEAMS.forEach((c) => ((c.wait = ''), (c.un = 0)))
    MAILS.forEach((m) => needs(m) && (m.act = '已完结'))
    setTab('today')
    $('#v-today').scrollTop = 0
  }
  if (k === 'reset') {
    const f = JSON.parse(FRESH)
    MAILS.splice(0, MAILS.length, ...f.MAILS)
    NEW_MAILS.splice(0, NEW_MAILS.length, ...f.NEW_MAILS)
    TEAMS.splice(0, TEAMS.length, ...f.TEAMS)
    Object.assign(S, {
      deck: ['d1', 'd2', 'd3'],
      tf: 'wait',
      fresh: false,
      filter: 'need',
      rsvp: {},
      soon: false
    })
    setDemo('off', false)
    popAll()
    flush(false)
    ask.items = 0
    $('#v-cal').innerHTML = ''
    setTab('today')
    $('#v-today').scrollTop = 0
  }
}

// ── 锁屏 ─────────────────────────────────────────────
const NTS = [
  [
    'n-sum',
    '夜里到了 4 封邮件',
    '3 封要你处理，最急的是供应商合同',
    '8:00',
    [['打开今日', 'today']]
  ],
  [
    'n-mail',
    'Dev Rao',
    '赔偿上限已谈拢，付款周期对方想维持 30 天。回复已经写好。',
    '6:52',
    [
      ['归档', 'arch'],
      ['处理完', 'done'],
      ['看回复', 'reply']
    ]
  ],
  ['n-team', 'Ben Ortiz · 发布小组', '价格页我来跟法务，可以吗？', '7:55', [['打开回复', 'team']]],
  ['n-appr', '周报助手等你批准', '把公告初稿发到「发布小组」', '7:42', [['打开看全文', 'approve']]]
]
function openLock() {
  $('#lock').hidden = false
  $('#status').classList.add('on-dark')
  $('#lock').innerHTML =
    `<div style="font-weight:600;font-size:20px">12 月 22 日 周二</div><h1>8:05</h1>
    <div class="nts">${NTS.map(([id, t, s, at, ac]) => `<div class="nt" id="${id}"><button data-a="nt" data-v="${id}"><span class="ico">${bot(28)}</span><span class="grow"><b style="display:flex;gap:8px"><span class="grow cut">${t}</span><span style="opacity:.7;font-weight:400;font-size:13px">${at}</span></b>${s}</span></button><div class="acts" hidden>${ac.map(([n, k]) => `<button class="btn" data-a="nact" data-v="${k}">${n}</button>`).join('')}</div></div>`).join('')}</div>
    <button data-a="unlock" style="position:absolute;inset:auto 0 calc(var(--sb) + 2px);height:44px;text-align:center;font-size:15px;opacity:.85">点通知看操作，点这里解锁</button>`
}
const closeLock = () => {
  const l = $('#lock')
  $('#status').classList.remove('on-dark')
  spring({
    from: 0,
    to: H(),
    ...PANEL,
    on: (y) => (l.style.transform = `translateY(${-y}px)`),
    done: () => ((l.hidden = true), (l.style.transform = ''))
  })
}
ACT.nt = (id) => $$('.nt .acts').forEach((a) => (a.hidden = a.parentElement.id !== id || !a.hidden))
ACT.unlock = closeLock
ACT.nact = (k) => {
  if (k === 'arch' || k === 'done') {
    $('#n-mail').remove()
    const m = mail('m4')
    if (k === 'arch') m.gone = 'arch'
    else m.act = '已完结'
    S.deck = S.deck.filter((d) => d !== 'd1')
    return RENDER[S.tab]()
  }
  popAll()
  setTab('today')
  closeLock()
  if (k === 'reply') {
    openThread('m4')
    setTimeout(() => openReply('m4'), 450)
  }
  if (k === 'approve') setTimeout(() => ACT.approve('d3'), 350)
  if (k === 'team') openTeam('t2')
}

// ── 宽屏旁边的说明 ───────────────────────────────────
function renderNote() {
  const b = (a, v, t, on) =>
    `<button data-a="${a}" data-v="${v}" ${on === undefined ? '' : `aria-pressed="${!!on}"`}>${t}</button>`
  $('#note').innerHTML =
    `<h1>MailAgent<br />手机原型</h1><p class="f2">内容都是编造的。可以滑动邮件、甩开卡片、把助手条往上拖。用手机打开更接近真实手感。</p>
    <h2>直接去看</h2><div class="go">${[
      ['today', '今日'],
      ['mail', '邮件'],
      ['thread', '会话'],
      ['reply', '回复'],
      ['approve', '审批'],
      ['ask', '助手'],
      ['teams', 'Teams'],
      ['chat', '聊天'],
      ['calendar', '日历'],
      ['search', '搜索'],
      ['lock', '锁屏'],
      ['setup', '首次连接']
    ]
      .map(([v, t]) => b('goto', v, t))
      .join('')}</div>
    <h2>切换情况</h2><div class="go">${b('nsw', 'off', 'Mac 不在线', S.off)}${b('nsw', 'soon', '10 分钟后有会', S.soon)}${b('nsw', 'calm', '减弱动态', S.calm)}${b('demo', 'new', '来新邮件')}${b('demo', 'clear', '都处理完')}${b('demo', 'reset', '全部重来')}</div>
    <h2>外观</h2><div class="go">${[
      ['', '跟随系统'],
      ['light', '浅色'],
      ['dark', '深色']
    ]
      .map(([k, t]) => b('theme', k, t, (document.documentElement.dataset.theme || '') === k))
      .join('')}</div>`
}
ACT.nsw = (k) => {
  setDemo(k, !S[k])
  redrawSet()
}
ACT.goto = (v) => {
  SH.slice().forEach((s) => s.close())
  if (ask.p > 0) askTo(0)
  if (!$('#lock').hidden) closeLock()
  popAll()
  if (!$('#setup').hidden) closeSetup()
  if (v === 'lock') return openLock()
  if (v === 'setup') return openSetup()
  setTab(
    {
      mail: 'mail',
      thread: 'mail',
      reply: 'mail',
      teams: 'teams',
      chat: 'teams',
      calendar: 'cal',
      search: 'search'
    }[v] || 'today'
  )
  if (v === 'thread' || v === 'reply') openThread('m4')
  if (v === 'reply') setTimeout(() => openReply('m4'), calm() ? 0 : 420)
  if (v === 'approve') ACT.approve('d3')
  if (v === 'chat') openTeam('t2')
  if (v === 'ask') openAsk($('#bar'))
}

// ── 启动 ─────────────────────────────────────────────
$('#status').innerHTML =
  `<b>8:05</b><i></i><span>${ic('wifi', 17, 2.4)}${ic('battery-medium', 24, 1.8)}</span>`
$('#nav').innerHTML =
  `<span class="mini"></span><button class="me" data-a="prefs" aria-label="设置，Mac 状态">${av('我', 34)}<i></i></button>`
renderChrome()
buildAsk()
renderBar()
renderNote()
for (const v of $$('.view')) v.addEventListener('scroll', () => onScroll(v), { passive: true })
const setTab0 = setTab
setTab = (t) => {
  setTab0(t)
  $('#nav .mini').textContent = {
    today: '今日',
    mail: '收件箱',
    teams: 'Teams',
    cal: '',
    search: '搜索'
  }[t]
}
setTab('today')
// 手机上键盘弹出时，把整个界面缩到键盘上方
const vv = window.visualViewport
const fitKeyboard = () => {
  const p = $('#phone')
  const kb = innerWidth <= 500 && innerHeight - vv.height > 120
  p.style.height = kb ? vv.height + 'px' : ''
  p.style.transform = kb ? `translateY(${vv.offsetTop}px)` : ''
}
vv?.addEventListener('resize', fitKeyboard)
vv?.addEventListener('scroll', fitKeyboard)
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (!$('#menu').hidden) $('#menu').hidden = true
  else if (!$('#lock').hidden) closeLock()
  else if (SH.length) topSheet().close()
  else if (ask.p > 0) askTo(0)
  else pop()
})
const start = () => /^#[a-z]+$/.test(location.hash) && ACT.goto(location.hash.slice(1))
addEventListener('hashchange', start)
start()
