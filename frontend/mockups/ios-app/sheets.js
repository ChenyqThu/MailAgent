// 半屏面板：回复、审批、日程、联系人、附件、邮箱切换、历史对话、Teams
const row2 = (k, v) => `<div class="kv"><span>${k}</span><span class="grow">${v}</span></div>`

// ── 回复 ─────────────────────────────────────────────
let R = null
function openReply(id) {
  const m = mail(id)
  const from = $('.page:last-child .rep')
  const last = R?.id === id ? R.text : m.draft
  R = { id, text: last, ai: last === m.draft && !!m.draft, back: null }
  const chips = Object.keys(m.alt)
  R.s = sheet({
    from: P[P.length - 1]?.mail === id && ask.p < 0.5 ? from : null,
    dets: [0.62, 0.95],
    head: `<div class="flex"><h3 class="grow">回复</h3><button class="s" style="color:var(--fg2);height:32px" data-a="sheetClose">存为草稿</button></div>
      <button class="s f2" data-a="rcpt" style="min-height:30px;display:flex;align-items:center;gap:4px">发给 ${esc(m.from)}${m.cc ? `，抄送 ${m.cc} 人` : ''} ${m.cc ? ic('chevron-down', 15, 2.2) : ''}</button><div id="rc" class="s" hidden>${row2('收件人', esc(m.from))}${row2('抄送', ['Emma Novak', 'Ben Ortiz', 'Chloe Park'].slice(0, m.cc).join('、'))}</div>`,
    body: `<div class="flex s f3" id="rai" style="min-height:26px;gap:7px"></div><textarea class="ed" id="rt" placeholder="写点什么" aria-label="回复正文">${esc(R.text)}</textarea><p class="xs f3" style="margin-top:14px">原邮件会引用在下面</p>`,
    foot: `<div class="hs flex" style="gap:8px;margin:0 -20px 10px;padding:0 20px">${chips.length ? `<span style="padding-right:2px">${bot(24)}</span>` : ''}${chips.map((c) => `<button class="chip" data-a="alt" data-v="${c}">${c}</button>`).join('')}${chips.length ? '<button class="chip" data-a="altBack" id="rb" hidden>恢复原稿</button>' : ''}</div>
      <div class="flex"><button class="gb" style="background:var(--press)" data-a="attach" aria-label="添加附件">${ic('paperclip', 21)}</button><span class="grow"></span><button class="btn pri" style="flex:none;padding:0 24px" data-a="send">${ic('send', 18)}发送</button></div>`
  })
  const t = $('#rt')
  const fit = () => (
    (t.style.height = 'auto'),
    (t.style.height = Math.max(t.scrollHeight, 120) + 'px')
  )
  t.addEventListener('input', () => {
    R.text = t.value
    R.ai = false
    mark()
    fit()
  })
  t.addEventListener('focus', () => R.s.to(1))
  const mark = () =>
    ($('#rai').innerHTML = R.ai
      ? `${ic('message-square-more', 15)}助手写的，发之前看一眼`
      : R.text
        ? '你改过的稿子'
        : '')
  R.draw = () => {
    t.value = R.text
    t.classList.remove('fade')
    void t.offsetWidth
    t.classList.add('fade')
    $('#rb').hidden = !R.back
    mark()
    fit()
  }
  mark()
  fit()
}
ACT.reply = (id) => openReply(id)
ACT.rcpt = () => ($('#rc').hidden = !$('#rc').hidden)
ACT.alt = (k) => {
  R.back ??= R.text
  R.text = mail(R.id).alt[k]
  R.ai = true
  R.draw()
}
ACT.altBack = () => {
  R.text = R.back
  R.back = null
  R.draw()
}
ACT.attach = () => toast('真机上从照片、文件或这封邮件里选', { icon: 'paperclip' })
ACT.send = () => {
  const { id, s, text } = R
  if (!text.trim()) return toast('还没有写内容', { icon: 'circle-alert' })
  const m = mail(id)
  const card = DECKS.find((d) => d.mail === id)
  const at = card ? S.deck.indexOf(card.id) : -1
  sent(id, true)
  if (at >= 0) S.deck.splice(at, 1)
  const el = toast(S.off ? '还没发出，等待 Mac 上线' : `已发给 ${m.from}`, {
    ms: 10000,
    undo: () => {
      sent(id, false)
      if (at >= 0) S.deck.splice(at, 0, card.id)
      RENDER[S.tab]()
      redrawThread(id)
      openReply(id)
    },
    commit: () => (R = null)
  })
  s.close(0, el)
  redrawThread(id)
  RENDER[S.tab]()
}

// ── 审批：先说做什么、影响谁，再看完整内容 ───────────
ACT.approve = (id) => {
  const s = sheet({
    dets: [0.64, 0.95],
    head: `<h3>把公告初稿发到「发布小组」</h3><p class="s f2" style="margin-top:3px">周报助手写的，想用你的 Teams 账号发</p>`,
    body: `${row2('发到', 'Teams 群聊「发布小组」')}${row2('谁会看到', 'Ada、Ben、Emma、Grace，共 4 人')}<div class="flex" style="margin:16px 0 6px"><b class="grow">完整内容</b><button class="s" style="color:var(--accent);height:36px" data-a="edit">修改</button></div><div class="body" id="ap">${DRAFT_POST.map((p) => `<p>${p}</p>`).join('')}</div>`,
    foot: `<button class="more glass" id="mo" data-a="more">${ic('arrow-down', 15, 2.4)}下面还有</button><div class="flex"><button class="btn" data-a="deny" data-v="${id}">拒绝</button><button class="btn pri" data-a="allow" data-v="${id}">批准并发送</button></div>`
  })
  const b = $('.sbd', s.el)
  const chk = () =>
    $('#mo') && ($('#mo').hidden = b.scrollTop + b.clientHeight > b.scrollHeight - 40)
  b.addEventListener('scroll', chk)
  new ResizeObserver(chk).observe(b)
}
ACT.more = () =>
  $('.sbd', topSheet().el).scrollTo({ top: 1e5, behavior: calm() ? 'auto' : 'smooth' })
ACT.edit = (v, el) => {
  const box = $('#ap')
  if ($('textarea', box)) {
    box.innerHTML = $('textarea', box)
      .value.split(/\n+/)
      .map((p) => `<p>${esc(p)}</p>`)
      .join('')
    el.textContent = '修改'
    return
  }
  const text = $$('p', box)
    .map((p) => p.textContent)
    .join('\n\n')
  box.innerHTML = `<textarea class="ed" aria-label="修改内容">${esc(text)}</textarea>`
  const t = $('textarea', box)
  t.style.height = t.scrollHeight + 'px'
  el.textContent = '改好了'
  topSheet().to(1)
}
const answer = (id, text, icon) => {
  topSheet().close()
  setTimeout(() => flyCard(id, text, icon, 10000), calm() ? 0 : 200)
}
ACT.allow = (id) => answer(id, S.off ? '已批准，等 Mac 上线后发出' : '已发到「发布小组」', 'send')
ACT.deny = (id) => answer(id, '已拒绝，周报助手不会发出', 'x')

// ── 日程 ─────────────────────────────────────────────
ACT.event = (id) => {
  const e = EVENTS.find((x) => x.id === id)
  const seg = () =>
    ['接受', '暂定', '拒绝']
      .map(
        (t) =>
          `<button data-a="rsvp" data-v="${id}:${t}" aria-pressed="${S.rsvp[id] === t}">${t}</button>`
      )
      .join('')
  sheet({
    dets: ['auto'],
    head: `<h3>${e.t}</h3><p class="s f2" style="margin-top:3px">${dName(e.d)}${e.all ? '，全天' : `，${hm(e.a)} 到 ${hm(e.b)}`}</p>`,
    body: `${e.note ? `<div class="dig" style="margin:6px 0 10px">${bot(24)}<span>${e.note}</span></div>` : ''}
      ${e.loc || e.link ? row2('地点', e.loc || '线上会议') : ''}${e.who ? row2('参会人', e.who.join('、')) : ''}
      ${e.ask ? `<p class="s f2" style="margin:16px 0 8px">Ben Ortiz 在等你回应</p><div class="seg" id="rs">${seg()}</div>` : ''}
      ${e.mail ? `<b style="display:block;margin:18px 0 2px">相关邮件</b>${e.mail.map((i) => `<button class="li" data-a="openMail" data-v="${i}">${av(mail(i).from, 34)}<span class="grow"><span class="cut" style="display:block">${mail(i).sub}</span><span class="s f3 cut" style="display:block">${mail(i).sum}</span></span></button>`).join('')}` : ''}`,
    foot: e.link
      ? `<div class="flex"><button class="btn ${e.d === 22 && (e.a - NOW < 0.5 || (S.soon && e.id === 'e1')) ? 'pri' : ''}" data-a="join">${ic('video', 20)}加入会议</button></div>`
      : ''
  })
  ACT.rsvp = (v) => {
    const [i, t] = v.split(':')
    S.rsvp[i] = t
    $('#rs').innerHTML = ['接受', '暂定', '拒绝']
      .map(
        (x) => `<button data-a="rsvp" data-v="${i}:${x}" aria-pressed="${x === t}">${x}</button>`
      )
      .join('')
    $('#v-cal').innerHTML = ''
    RENDER[S.tab]()
  }
}
ACT.join = () => toast('真机上会打开会议 App', { icon: 'video' })
ACT.openMail = (id) => {
  topSheet()?.close()
  openThread(id)
}

// ── 联系人、附件、邮箱、历史、Teams ──────────────────
ACT.person = (n) => {
  const p = PEOPLE[n]
  if (!p) return
  const ms = MAILS.filter((m) => m.from === n)
  sheet({
    head: `<div class="flex" style="gap:14px">${av(n, 58)}<div class="grow"><h3>${n}</h3><p class="s f2">${p.role} · ${p.org}</p></div></div>`,
    body: `<div class="dig" style="margin:10px 0">${bot(24)}<span>${p.note}</span></div>${row2('邮箱', p.mail)}${row2('往来', p.n + ' 封')}<b style="display:block;margin:18px 0 2px">最近的邮件</b>${ms.map((m) => `<button class="li" data-a="openMail" data-v="${m.id}"><span class="grow"><span class="cut" style="display:block">${m.sub}</span><span class="s f3 cut" style="display:block">${m.sum}</span></span><span class="xs f3">${m.at}</span></button>`).join('')}`
  })
}
const PREVIEW = {
  'Q1 发布清单.xlsx': [
    ['项目', '负责人', '状态', '日期'],
    ['新版引导', 'Chloe', '待定', '1 月 6 日'],
    ['价格页', 'Ben', '完成', '1 月 6 日'],
    ['价格页英文版', 'Ben', '等法务', '待定'],
    ['发布公告', 'Grace', '初稿', '1 月 5 日'],
    ['大附件修复', 'Hiro', '完成', '12 月 20 日']
  ],
  '预算明细 v2.pdf': MAILS.find((m) => m.id === 'm2').table
}
ACT.file = (n) => {
  const t = PREVIEW[n]
  sheet({
    dets: [0.6, 0.95],
    head: `<h3>${n}</h3><p class="s f2" style="margin-top:3px">${mail(FILES.find((f) => f[0] === n)[1]).from} 的邮件</p>`,
    body: `<div class="body" style="padding-top:8px">${t ? `<div class="tw hs"><table>${t.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>` : '<p><b>第 7 条 赔偿责任</b></p><p>任何一方因违约承担的赔偿总额，不超过本合同约定金额的一倍。</p><p><b>第 9 条 付款</b></p><p>甲方在收到有效发票后 30 天内付款。</p>'}</div>`
  })
}
ACT.box = () =>
  sheet({
    head: '<h3>邮箱</h3>',
    body:
      [
        ['inbox', '收件箱', MAILS.filter((m) => m.un).length],
        ['flag', '标旗', MAILS.filter((m) => m.fl).length],
        ['send', '已发送', ''],
        ['file-text', '草稿', ''],
        ['archive', '归档', ''],
        ['bell', '系统通知', 9]
      ]
        .map(
          ([i, t, n], k) =>
            `<button class="li" data-a="boxPick" data-v="${k}"><span class="f2">${ic(i, 21)}</span><span class="grow">${t}</span><span class="f3 s">${n}</span>${k ? '' : `<span style="color:var(--accent)">${ic('check', 20, 2.4)}</span>`}</button>`
        )
        .join('') + '<p class="xs f3" style="padding:14px 0 4px">新建、改名和排序在 Mac 上做。</p>'
  })
ACT.boxPick = (k) => {
  topSheet().close()
  if (k === '1') ACT.filter('fl')
  else if (k !== '0') toast('原型只准备了收件箱', { icon: 'inbox' })
}
ACT.hist = () =>
  sheet({
    head: '<div class="flex"><h3 class="grow">对话</h3><button class="btn" style="height:38px;padding:0 15px" data-a="newChat">新对话</button></div>',
    body: CHATS.map(
      ([t, d]) =>
        `<button class="li" data-a="oldChat"><span class="grow cut">${t}</span><span class="s f3">${d}</span></button>`
    ).join('')
  })
ACT.newChat = () => {
  topSheet().close()
  ask.run++
  ask.items = 0
  setBusy('')
  ask.ctx ??= ctxNow()
  renderStart()
}
ACT.oldChat = () => {
  topSheet().close()
  toast('原型没有准备旧对话的内容', { icon: 'history' })
}
ACT.teams = () =>
  sheet({
    head: `<div class="flex">${av(TEAMS_WAIT.who, 44)}<div class="grow"><h3>${TEAMS_WAIT.who}</h3><p class="s f2">${TEAMS_WAIT.room} · ${TEAMS_WAIT.at}</p></div></div>`,
    body: `<p style="padding:8px 0 4px">${TEAMS_WAIT.text}</p><p class="s f3">回复在 Teams 里写，这里只提醒你有人在等。</p>`,
    foot: `<div class="flex"><button class="btn" data-a="teamsDone">不用回</button><button class="btn fg" data-a="teamsOpen">在 Teams 里打开</button></div>`
  })
ACT.teamsDone = () => {
  topSheet().close()
  S.teams = false
  RENDER.today()
  toast('不再提醒这条 Teams 消息', { undo: () => ((S.teams = true), RENDER.today()) })
}
ACT.teamsOpen = () => (topSheet().close(), toast('真机上会跳到 Teams', { icon: 'external-link' }))
ACT.tmore = (id) => {
  const m = mail(id)
  sheet({
    head: '<h3>更多</h3>',
    body: [
      ['forward', '转发'],
      ['mail-open', '标为未读'],
      ['pin', '置顶'],
      ['languages', '翻译'],
      ['list-checks', '加到事项'],
      ['trash-2', '删除']
    ]
      .map(
        ([i, t]) =>
          `<button class="li" data-a="moreDo" data-v="${t}:${m.id}" ${t === '删除' ? 'style="color:var(--crit)"' : ''}><span class="grow">${t}</span>${ic(i, 21)}</button>`
      )
      .join('')
  })
}
ACT.moreDo = (v) => {
  const [t, id] = v.split(':')
  topSheet().close()
  if (t === '标为未读') {
    mail(id).un = 1
    return pop()
  }
  if (t === '删除') {
    pop()
    const m = mail(id)
    m.gone = 'del'
    RENDER[S.tab]()
    return toast(`已删除「${m.sub}」`, {
      undo: () => ((m.gone = null), RENDER[S.tab](), unfold(id))
    })
  }
  toast(`${t}：原型没有做这一步`, { icon: 'circle-alert' })
}
