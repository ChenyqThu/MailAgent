// Teams：会话列表和聊天页。聊天页的输入框常驻底部，助手写好的一句放在它上方
const team = (id) => TEAMS.find((c) => c.id === id)
const teamAv = (c, s = 44) =>
  c.grp || c.ch
    ? `<span class="av sys" style="width:${s}px;height:${s}px" aria-hidden="true">${ic(c.ch ? 'hash' : 'users', s * 0.48)}</span>`
    : av(c.name, s)
const lastLine = (c) => {
  const x = c.msgs.at(-1)
  return x[0] === '我' ? `我：${x[2]}` : c.grp || c.ch ? `${x[0]}：${x[2]}` : x[2]
}
const teamRow = (c) => `
  <button class="li tr0" data-a="team" data-v="${c.id}">${teamAv(c)}<span class="grow">
    <span class="flex" style="gap:8px"><b class="grow cut">${c.name}</b><span class="xs f3">${c.at}</span></span>
    <span class="flex s" style="gap:8px"><span class="grow cut ${c.un ? '' : 'f2'}">${c.wait || lastLine(c)}</span>${c.un ? `<i class="cnt" aria-label="${c.un} 条未读">${c.un}</i>` : ''}</span></span></button>`

const TF = [
  ['wait', '等你回', (c) => c.wait],
  ['all', '全部', () => true],
  ['un', '未读', (c) => c.un]
]
RENDER.teams = () => {
  const v = $('#v-teams')
  const list = TEAMS.filter(TF.find((f) => f[0] === S.tf)[2])
  v.innerHTML = `
    <h1>Teams</h1>
    <div class="chips hs">${TF.map(([k, t, fn]) => `<button class="chip" data-a="tfilter" data-v="${k}" aria-pressed="${k === S.tf}">${t} ${TEAMS.filter(fn).length}</button>`).join('')}</div>
    <div>${list.map(teamRow).join('')}</div>
    ${list.length ? '' : `<div class="none" style="margin-top:20px">${bot(40, 'wink')}<div><b>${S.tf === 'wait' ? '没有人在等你回' : '都看过了'}</b><div class="s f2">全部 ${TEAMS.length} 个会话在「全部」里。</div></div></div>`}`
}
ACT.tfilter = (k) => {
  S.tf = k
  RENDER.teams()
}
ACT.team = (id) => openTeam(id)

// ── 聊天页 ───────────────────────────────────────────
const bubble = (c, i) => {
  const [who, at, text, x = {}] = c.msgs[i]
  const me = who === '我'
  const cont = c.msgs[i - 1]?.[0] === who
  const many = c.grp || c.ch
  return `<div class="mg ${me ? 'me2' : ''} ${cont ? 'cont' : ''}" data-i="${i}">
    ${me || !many ? '' : cont ? '<i class="sp"></i>' : av(who, 32)}
    <div class="mc">${!me && many && !cont ? `<div class="xs f3">${who} · ${at}</div>` : ''}
      <button class="bb" data-a="mact" data-v="${c.id}:${i}">${x.q ? `<span class="mq"><b>${x.q[0]}</b>${esc(x.q[1])}</span>` : ''}${esc(text).replace('@我', '<b style="color:var(--accent)">@我</b>')}${x.tr ? `<span class="mt">${x.tr}</span>` : ''}</button>
      ${x.f ? `<button class="att" data-a="file" data-v="${x.f}">${ic('file-spreadsheet', 22)}<span>${x.f}</span></button>` : ''}
      ${x.re ? `<span class="re">${x.re}</span>` : ''}${x.st ? `<div class="xs f3 st">${x.st}${x.undo ? `<button data-a="tundo" data-v="${i}">撤销</button>` : ''}</div>` : ''}</div></div>`
}
function teamHtml(c) {
  const from = c.msgs.length - (c.seen ?? 0)
  return `
    <header class="pnav">${backBtn}<div class="ptt"><b class="cut">${c.name}</b>${c.grp || c.ch ? `<span class="xs f3">${c.who.length + 1} 人</span>` : ''}</div><button class="gb glass" data-a="askHere" aria-label="问助手">${bot(26)}</button></header>
    <div class="scroll chat"><div class="day" style="text-align:center">昨天</div>
      ${c.msgs.map((_, i) => (c.seen && i === from ? '<div class="newl">新消息</div>' : '') + bubble(c, i)).join('')}</div>
    <div class="cbox">${c.wait && c.draft ? `<div class="sugg glass"><div class="flex" style="gap:8px">${bot(24)}<span class="grow s">${c.draft}</span></div><div class="flex" style="margin-top:8px"><button class="btn" data-a="noReply" data-v="${c.id}">不用回</button><button class="btn fg" data-a="useDraft" data-v="${c.id}">用这句</button></div></div>` : ''}
      <div class="field glass"><button class="plus" data-a="attach" aria-label="添加照片或文件">${ic('plus', 23, 2.1)}</button><textarea rows="1" placeholder="发消息" aria-label="发消息给 ${c.name}"></textarea><button class="send" data-a="tsend" data-v="${c.id}" disabled aria-label="发送">${ic('arrow-up', 21, 2.4)}</button></div></div>`
}
function openTeam(id) {
  const c = team(id)
  c.seen = c.un || 0
  c.un = 0
  bindChat(push(teamHtml(c), { team: id }))
}
function bindChat(p) {
  const t = $('textarea', p.el)
  const c = team(p.team)
  const log = $('.chat', p.el)
  const fit = () => {
    t.style.height = '40px'
    t.style.height = Math.min(t.scrollHeight, 120) + 'px'
    $('.send', p.el).disabled = !t.value.trim()
    c.text = t.value
  }
  p.fit = fit
  t.value = c.text || ''
  t.addEventListener('input', fit)
  const box = $('.cbox', p.el)
  // 输入区变高时，最后一条消息跟着往上让
  new ResizeObserver(() => {
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80
    log.style.paddingBottom = box.offsetHeight + 34 + 'px'
    if (stick) log.scrollTop = log.scrollHeight
  }).observe(box)
  log.style.paddingBottom = box.offsetHeight + 34 + 'px'
  log.scrollTop = log.scrollHeight
  fit()
}
const chatPage = (id) => P.find((p) => p.team === id)
const redrawChat = (id) => {
  const p = chatPage(id)
  if (!p) return
  p.el.innerHTML = teamHtml(team(id))
  bindChat(p)
}
function teamFill(id) {
  const c = team(id)
  c.text = c.draft
  redrawChat(id)
}
ACT.useDraft = (id) => {
  const c = team(id)
  c.text = c.draft
  c.draft0 = c.draft
  c.draft = ''
  redrawChat(id)
  $('textarea', chatPage(id).el).focus({ preventScroll: true })
}
ACT.noReply = (id) => {
  const c = team(id)
  const was = c.wait
  c.wait = ''
  redrawChat(id)
  toast(`「${c.name}」不再提醒你回`, {
    undo: () => ((c.wait = was), redrawChat(id), RENDER[S.tab]())
  })
}
// 撤销放在刚发的那条消息下面，不用底部的撤销条，免得盖住消息
let sending = null
ACT.tsend = (id) => {
  const c = team(id)
  const text = c.text.trim()
  const was = { wait: c.wait, draft: c.draft || c.draft0, at: c.at, text }
  const msg = ['我', '8:05', text, { st: S.off ? '还没发出，等待 Mac 上线' : '已发出', undo: 1 }]
  c.msgs.push(msg)
  Object.assign(c, { text: '', wait: '', seen: 0, at: '8:05' })
  redrawChat(id)
  $('.mg:last-child', chatPage(id).el).classList.add('fade')
  sending = { id, msg, was }
  setTimeout(() => {
    msg[3].undo = 0
    $(`.st button[data-v="${c.msgs.indexOf(msg)}"]`, chatPage(id)?.el)?.remove()
  }, 10000)
}
ACT.tundo = () => {
  const { id, msg, was } = sending
  const c = team(id)
  c.msgs.splice(c.msgs.indexOf(msg), 1)
  Object.assign(c, was)
  redrawChat(id)
}
ACT.mact = (v) => {
  const [id, i] = v.split(':')
  const c = team(id)
  const [who, at, text] = c.msgs[i]
  $('#menu').hidden = false
  $('#menu').innerHTML =
    `<div class="pv"><div class="flex">${av(who)}<div class="grow"><b>${who}</b><div class="xs f3">${at}</div></div></div><p style="margin-top:10px">${esc(text)}</p></div>
    <div class="ml">${[
      ['回复', 'reply'],
      ['加表情', 'smile'],
      ['复制', 'copy'],
      ['翻译', 'languages'],
      ['加到事项', 'list-checks']
    ]
      .map(([t, n]) => `<button data-a="mdo" data-v="${t}">${t}${ic(n, 20)}</button>`)
      .join('')}</div>`
}
ACT.mdo = (t) => toast(`${t}：原型没有做这一步`, { icon: 'circle-alert' })
