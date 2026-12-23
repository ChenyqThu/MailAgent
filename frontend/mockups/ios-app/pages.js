// 页面：今日、邮件、会话、日历、搜索、设置、简报、事项
const RENDER = {}
const evTime = (e) => (e.all ? '全天' : hm(e.a))
const evRow = (e) => `
  <button class="ev" data-a="event" data-v="${e.id}">
    <time>${evTime(e)}</time>
    <span class="grow"><b style="display:block">${e.t}</b><span class="s f3">${[e.all ? '' : hm(e.a) + ' 到 ' + hm(e.b), e.matter ? '事项' : e.loc || (e.link ? '线上' : ''), S.rsvp[e.id] ? '已' + S.rsvp[e.id] : e.ask ? '等你回应' : ''].filter(Boolean).join(' · ')}</span></span>
    ${e.link && !e.all ? `<span class="f3" style="padding-top:2px">${ic('video', 20)}</span>` : ''}
  </button>`

// ── 今日 ─────────────────────────────────────────────
RENDER.today = () => {
  const v = $('#v-today')
  const todo = MAILS.filter(
    (m) => needs(m) && !S.deck.some((d) => DECKS.find((x) => x.id === d).mail === m.id)
  )
  const n = S.deck.length
  const night = MAILS.filter((m) => m.g === '夜里到的' && needs(m)).length
  const line = n
    ? `${night ? `夜里到了 4 封邮件，${night} 封要处理。` : ''}${n} 件事等你决定，9:30 有设计评审。`
    : todo.length
      ? `等你决定的都做完了。还有 ${todo.length} 封邮件要处理，9:30 有设计评审。`
      : '今天的事都处理完了。9:30 有设计评审。'
  const e1 = EVENTS.find((e) => e.id === 'e1')
  v.innerHTML = `
    <div class="s f3" style="margin-bottom:2px">12 月 22 日 周二</div>
    <h1>今日</h1>
    <div class="brief">${bot(30, n || todo.length ? '' : 'wink')}<span>${line.replace(/(\d) ([封件])/g, '$1\u00a0$2')}</span></div>
    ${S.off ? `<button class="none s f2" style="width:100%;margin-bottom:22px;padding:14px 18px" data-a="prefs">${ic('wifi-off', 20)}<span class="grow">Mac 不在线，显示的是 7:58 的内容。能看能改，发送会等它上线。</span></button>` : ''}
    ${S.soon ? `<div class="soon"><div class="s" style="color:var(--accent);font-weight:600">10 分钟后开始</div><h3 style="font-size:20px;margin:2px 0">${e1.t}</h3><p class="s f2">${e1.loc} · Chloe Park、Felix Braun<br>${e1.note}</p><div class="acts"><button class="btn fg" data-a="event" data-v="e1">看会前准备</button></div></div>` : ''}
    <div id="deck"></div>
    ${todo.length ? `<h2>要处理的邮件</h2><div>${todo.map(rowHtml).join('')}</div>` : ''}
    ${
      TEAMS.some((c) => c.wait)
        ? `<h2>Teams 里等你回</h2><div>${TEAMS.filter((c) => c.wait)
            .map(teamRow)
            .join('')}</div>`
        : ''
    }
    <h2>接下来的会</h2>
    <div>${EVENTS.filter((e) => e.d === 22 && !(S.soon && e.id === 'e1'))
      .map(evRow)
      .join('')}</div>
    <h2>助手做完的</h2>
    <div>${REPORTS.map((r) => `<button class="li" data-a="report" data-v="${r.id}"><span class="grow"><b>${r.t}</b><span class="xs f3"> · ${r.by} · ${r.at}</span><span class="s f2 cut" style="display:block">${r.lead}</span></span><span class="f3">${ic('chevron-right', 18)}</span></button>`).join('')}</div>`
  bindRows(v)
  renderDeck()
}

// ── 决定卡片 ─────────────────────────────────────────
function cardHtml(id) {
  const c = DECKS.find((x) => x.id === id)
  const src = c.mail
    ? `<button class="s f3" style="display:inline-flex;align-items:center;gap:5px;min-height:44px;margin:-8px 0" data-a="open" data-v="${c.mail}">${ic('mail', 15)}看原邮件${ic('chevron-right', 14)}</button>`
    : ''
  const body = {
    send: () =>
      `<p class="quote">${esc(mail(c.mail).draft.split(/\n+/).slice(1).join('\n'))}</p><div class="acts"><button class="btn pri grow" data-a="cardSend" data-v="${id}">${ic('send', 18)}发送</button><button class="btn" data-a="reply" data-v="${c.mail}">改一下</button></div>`,
    pick: () =>
      c.opts
        .map(
          ([t, h], i) =>
            `<button class="opt" data-a="cardPick" data-v="${id}:${i}"><b>${t}</b><span class="s f2">${h}</span></button>`
        )
        .join(''),
    approve: () =>
      `<p class="quote">${DRAFT_POST[0]}\n${DRAFT_POST[1]}</p><div class="acts"><button class="btn fg grow" data-a="approve" data-v="${id}">看全文再批准</button></div>`
  }[c.k]()
  return `<span class="later">先放着</span><div class="flex">${c.who === '周报助手' ? bot(28) : av(c.who, 28)}<span class="s f2">${c.who}</span></div><h3>${c.t}</h3><p class="s f2">${c.why}</p>${src}${body}`
}
const deckPos = (i) => ({ y: i * 11, k: 1 - i * 0.045 })
function renderDeck() {
  const d = $('#deck')
  if (!d) return
  if (!S.deck.length) {
    d.style.height = ''
    d.innerHTML = `<div class="none">${bot(40, 'wink')}<div><b>没有等你决定的事</b><div class="s f2">有新的会出现在这里，重要的会推送。</div></div></div>`
    return
  }
  d.innerHTML =
    S.deck
      .slice(0, 3)
      .map(
        (id, i) =>
          `<article class="dc" data-id="${id}" style="z-index:${9 - i}" ${i ? 'inert' : ''}>${cardHtml(id)}</article>`
      )
      .reverse()
      .join('') + `<div class="dots" id="dcn"></div>`
  layDeck()
  bindCard($('.dc:not([inert])', d))
}
/** 按最上面一张的高度排好，后面的卡片只露出下沿 */
function layDeck(p = 0) {
  const cards = $$('.dc').sort((a, b) => b.style.zIndex - a.style.zIndex)
  const h = cards[0].offsetHeight
  const h2 = cards[1] ? ((cards[1].style.height = ''), cards[1].offsetHeight) : h
  const hh = mix(h, h2, p)
  cards.forEach((c, i) => {
    if (!i) return
    const a = deckPos(i)
    const b = deckPos(i - 1)
    c.style.height = hh + 'px'
    c.style.overflow = 'hidden'
    c.style.transform = `translateY(${mix(a.y, b.y, p)}px) scale(${mix(a.k, b.k, p)})`
    const inner = i === 1 ? p : 0
    ;[...c.children].forEach((x) => !x.classList.contains('later') && (x.style.opacity = inner))
  })
  $('#deck').style.height = hh + 52 + 'px'
  $('#dcn').style.cssText = `position:absolute;left:0;right:0;bottom:0`
  $('#dcn').textContent = S.deck.length > 1 ? `还有 ${S.deck.length - 1} 件，左右滑先放着` : ''
}
function bindCard(card) {
  let x = 0
  let base = 0
  let s
  const set = (v) => {
    x = v
    card.style.transform = `translateX(${v}px) rotate(${v / 28}deg)`
    $('.later', card).style.opacity = clamp((Math.abs(v) - 24) / 60)
    layDeck(clamp(Math.abs(v) / 260))
  }
  drag(card, {
    axis: 'x',
    start: () => S.deck.length > 1 && (s?.stop(), (base = x), true),
    move: (d) => set(base + d),
    end: (d, v) => {
      const aim = x + project(v)
      if (Math.abs(aim) < 150) return (s = spring({ from: x, to: 0, v, ...FLING, on: set }))
      spring({
        from: x,
        to: Math.sign(aim) * (W() + 80),
        v,
        ...FLING,
        eps: 16,
        on: set,
        done: () => {
          S.deck.push(S.deck.shift())
          renderDeck()
        }
      })
    }
  })
}
/** 作答后卡片朝上飞走。撤销时从上面飞回 */
function flyCard(id, text, icon, ms, commit) {
  const card = $(`.dc[data-id="${id}"]`)
  const at = S.deck.indexOf(id)
  const gone = () => {
    S.deck = S.deck.filter((x) => x !== id)
    commit?.()
    RENDER.today()
    toast(text, {
      ms,
      icon,
      undo: () => {
        S.deck.splice(at, 0, id)
        commit?.(true)
        RENDER.today()
        const c = $(`.dc[data-id="${id}"]`)
        if (c && S.tab === 'today')
          spring({
            from: 1,
            to: 0,
            ...FLING,
            eps: 0.004,
            on: (p) => (
              (c.style.transform = `translateY(${-p * 420}px)`),
              (c.style.opacity = 1 - p * 0.8)
            )
          })
      }
    })
  }
  if (!card || S.tab !== 'today' || P.length) return gone()
  card.style.pointerEvents = 'none'
  spring({
    from: 0,
    to: 1,
    ...PANEL,
    eps: 0.01,
    on: (p) => (
      (card.style.transform = `translateY(${-p * 420}px) scale(${1 - p * 0.12})`),
      (card.style.opacity = 1 - p),
      layDeck(clamp(p))
    ),
    done: gone
  })
}
const sent = (id, on) => {
  const m = mail(id)
  m.sent = on
  m.wait = on && S.off
  if (on) m.un = 0
}
ACT.cardSend = (id) => {
  const c = DECKS.find((x) => x.id === id)
  flyCard(id, S.off ? '还没发出，等待 Mac 上线' : `已发给 ${c.who}`, 'send', 10000, (back) =>
    sent(c.mail, !back)
  )
}
ACT.cardPick = (v) => {
  const [id, i] = v.split(':')
  const c = DECKS.find((x) => x.id === id)
  flyCard(id, `定了：${c.opts[i][0]}，已回复 ${c.who}`, 'check', 10000, (back) =>
    sent(c.mail, !back)
  )
}

// ── 邮件 ─────────────────────────────────────────────
const FILTERS = [
  ['need', '需要处理', needs],
  ['all', '全部', (m) => !m.gone],
  ['un', '未读', (m) => !m.gone && m.un],
  ['fl', '标旗', (m) => !m.gone && m.fl]
]
RENDER.mail = () => {
  const v = $('#v-mail')
  const list = MAILS.filter(FILTERS.find((f) => f[0] === S.filter)[2])
  let day = ''
  v.innerHTML = `
    <h1><button data-a="box">收件箱${ic('chevron-down', 22, 2.6)}</button></h1>
    <div class="chips hs">${FILTERS.map(([k, t, fn]) => `<button class="chip" data-a="filter" data-v="${k}" aria-pressed="${k === S.filter}">${t} ${MAILS.filter(fn).length}</button>`).join('')}</div>
    ${list.map((m) => (m.g !== day ? `${day ? '</div>' : ''}<div class="day">${(day = m.g)}</div><div>` : '') + rowHtml(m)).join('')}${day ? '</div>' : ''}
    ${list.length ? '' : `<div class="none" style="margin-top:20px">${bot(40, 'wink')}<div><b>${S.filter === 'need' ? '要处理的都处理完了' : '这里没有邮件'}</b><div class="s f2">${S.filter === 'need' ? `另外 ${MAILS.filter((m) => !m.gone).length} 封不需要你做什么。` : '换一个筛选看看。'}</div></div></div>`}`
  bindRows(v)
}
ACT.filter = (k) => {
  S.filter = k
  RENDER.mail()
}
ACT.open = (id) => openThread(id)
ACT.showNew = () => {
  S.fresh = false
  $('#pill').hidden = true
  MAILS.unshift(...NEW_MAILS.splice(0))
  if (S.filter === 'fl') S.filter = 'all'
  RENDER.mail()
  $('#v-mail').scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' })
}

// ── 会话 ─────────────────────────────────────────────
function threadHtml(m) {
  const paras = m.body
    .map((p, i) => `<p>${esc(p)}</p>${m.tr ? `<div class="tr">${m.tr[i]}</div>` : ''}`)
    .join('')
  return `
    <header class="pnav">${backBtn}<div class="gc glass"><button data-a="tflag" data-v="${m.id}" aria-label="标旗" style="${m.fl ? 'color:var(--accent)' : ''}">${ic('flag', 21)}</button><button data-a="tmore" data-v="${m.id}" aria-label="更多">${ic('ellipsis', 22, 2.4)}</button></div></header>
    <div class="scroll">
      <div class="title">${esc(m.sub)}</div>
      <div class="s" style="margin-top:4px"><span class="p${m.pri}">${m.pri}</span><span class="f3"> · ${m.sent ? '已回复' : m.act}</span></div>
      <div class="dig">${bot(24)}<span>${m.dig}</span></div>
      ${m.old ? `<button class="old" data-a="old" aria-expanded="false">${ic('chevron-right', 17, 2.4)}更早的 ${m.old.length} 封</button><div hidden>${m.old.map(([w, t, b]) => `<div class="om"><b>${w}</b> <span class="f3">${t}</span><div class="f2">${b}</div></div>`).join('')}</div>` : ''}
      <button class="hd" data-a="${PEOPLE[m.from] ? 'person' : ''}" data-v="${m.from}">${av(m.from, 42)}<span class="grow"><b>${esc(m.from)}</b><span class="xs f3" style="display:block">${m.cc ? `发给我，抄送 ${m.cc} 人` : '只发给我'}</span></span><span class="xs f3">${m.at}</span></button>
      <div class="body">${paras}${m.table ? `<div class="tw hs"><table>${m.table.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>` : ''}${(m.tail || []).map((p) => `<p>${p}</p>`).join('')}</div>
      ${(m.att || []).map(([n, z]) => `<button class="att" data-a="file" data-v="${n}">${ic(/xlsx/.test(n) ? 'file-spreadsheet' : 'file-text', 22)}<span>${n}<span class="xs f3" style="display:block">${z}</span></span></button>`).join('')}
    </div>
    <div class="tool"><div class="gc glass"><button data-a="tact" data-v="arch:${m.id}" aria-label="归档">${ic('archive', 23)}</button><button data-a="tact" data-v="done:${m.id}" aria-label="处理完">${ic('circle-check', 23)}</button><button data-a="askHere" aria-label="问助手">${bot(28)}</button></div>
    ${m.bot ? '' : `<button class="rep" data-a="reply" data-v="${m.id}">${ic('reply', 20, 2.2)}回复${m.draft && !m.sent && needs(m) ? '<small>草稿已备好</small>' : ''}</button>`}</div>`
}
function openThread(id) {
  const m = mail(id)
  m.un = 0
  push(threadHtml(m), { mail: id })
}
const redrawThread = (id) => {
  const p = P[P.length - 1]
  if (p?.mail === id) p.el.innerHTML = threadHtml(mail(id))
}
ACT.old = (v, el) => {
  const on = el.getAttribute('aria-expanded') !== 'true'
  el.setAttribute('aria-expanded', on)
  el.nextElementSibling.hidden = !on
}
ACT.tflag = (id, el) => {
  const m = mail(id)
  m.fl = m.fl ? 0 : 1
  el.style.color = m.fl ? 'var(--accent)' : ''
}
ACT.tact = (v) => {
  const [k, id] = v.split(':')
  pop()
  finish(id, k)
}

// ── 日历 ─────────────────────────────────────────────
const DW = ['一', '二', '三', '四', '五', '六', '日']
const dName = (d) => (d > 31 ? `1 月 ${d - 31} 日` : `12 月 ${d} 日`) + ` 周${DW[(d - 21) % 7]}`
RENDER.cal = () => {
  const v = $('#v-cal')
  if (v.childElementCount) return
  const wk = (a) =>
    `<div>${DW.map((n, i) => `<button data-a="day" data-v="${a + i}" class="${a + i === 22 ? 'now' : ''}">周${n}<b>${a + i > 31 ? a + i - 31 : a + i}</b><i class="${EVENTS.some((e) => e.d === a + i) ? 'has' : ''}"></i></button>`).join('')}</div>`
  v.innerHTML = `<h1>日历</h1><div class="week hs">${wk(21)}${wk(28)}</div><div id="ag">${Array.from(
    { length: 14 },
    (_, i) => 21 + i
  )
    .map((d) => {
      const es = EVENTS.filter((e) => e.d === d)
      const at = es.findIndex((e) => !e.all && e.b > NOW)
      const rows = es
        .map(
          (e, i) =>
            (d === 22 && i === at ? `<div class="nowl">现在 ${hm(NOW)}</div>` : '') + evRow(e)
        )
        .join('')
      return `<div data-d="${d}"><h2 style="${d === 22 ? 'color:var(--accent)' : ''}">${d === 22 ? '今天 · ' : d === 23 ? '明天 · ' : ''}${dName(d)}</h2>${rows || '<p class="s f3" style="padding:8px 0 4px">没有日程</p>'}</div>`
    })
    .join('')}</div>`
  const ag = $('#ag')
  let hold = 0
  ag.addEventListener('scroll', () => {
    if (performance.now() < hold) return
    const top = [...ag.children].filter((x) => x.offsetTop <= ag.scrollTop + 30).pop()
    if (top) mark(+top.dataset.d)
  })
  ACT.day = (d) => {
    hold = performance.now() + 700
    mark(+d)
    ag.scrollTo({ top: $(`[data-d="${d}"]`, ag).offsetTop, behavior: calm() ? 'auto' : 'smooth' })
  }
  const mark = (d) => {
    $$('.week button', v).forEach((b) => b.setAttribute('aria-pressed', +b.dataset.v === d))
    const w = $('.week', v)
    const x = d > 27 ? w.clientWidth : 0
    if (Math.abs(w.scrollLeft - x) > 4)
      w.scrollTo({ left: x, behavior: calm() ? 'auto' : 'smooth' })
  }
  ag.scrollTop = $('[data-d="22"]', ag).offsetTop
  mark(22)
}

// ── 搜索 ─────────────────────────────────────────────
function hl(s, q) {
  const i = s.toLowerCase().indexOf(q.toLowerCase())
  return i < 0
    ? esc(s)
    : esc(s.slice(0, i)) +
        `<b style="color:var(--accent)">${esc(s.slice(i, i + q.length))}</b>` +
        esc(s.slice(i + q.length))
}
RENDER.search = () => renderSearch()
function renderSearch() {
  const q = $('#sq').value.trim()
  const v = $('#v-search')
  $('#sbtn .clr').hidden = !q
  if (!q) {
    v.innerHTML = `<h1>搜索</h1><h2>最近搜过</h2>${['付款周期', '发布清单', 'Ben 预算'].map((t) => `<button class="li" data-a="sfill" data-v="${t.replace('Ben ', '')}"><span class="f3">${ic('clock', 19)}</span><span class="grow">${t}</span></button>`).join('')}
      <h2>常联系的人</h2><div class="hs" style="display:flex;gap:20px;margin:6px -20px;padding:4px 20px">${Object.keys(
        PEOPLE
      )
        .slice(0, 7)
        .map(
          (n) =>
            `<button data-a="person" data-v="${n}" style="flex:none;display:grid;justify-items:center;gap:6px" class="xs">${av(n, 54)}${n.split(' ')[0]}</button>`
        )
        .join('')}</div>`
    return
  }
  const has = (...s) => s.join(' ').toLowerCase().includes(q.toLowerCase())
  const ms = MAILS.filter((m) =>
    has(m.from, m.sub, m.sum, m.body.join(' '), (m.old || []).join(' '))
  )
  const fs = FILES.filter((f) => has(f[0]))
  const ps = Object.keys(PEOPLE).filter((n) => has(n, PEOPLE[n].org, PEOPLE[n].role))
  const cs = TEAMS.filter((c) => has(c.name, c.msgs.map((x) => x[2]).join(' ')))
  const ts = MATTERS.filter((t) => has(t.t, t.sum, t.todo.join(' ')))
  const li = (a, id, l, t, s) =>
    `<button class="li" data-a="${a}" data-v="${esc(id)}">${l}<span class="grow"><span class="cut" style="display:block">${t}</span><span class="s f3 cut" style="display:block">${s}</span></span></button>`
  const sec = (t, a) => (a.length ? `<h2>${t}</h2>${a.join('')}` : '')
  v.innerHTML = `<h1>搜索</h1>
    <button class="li" style="margin-top:14px" data-a="sask">${bot(30)}<span class="grow cut">问助手「${esc(q)}」</span><span class="f3">${ic('arrow-up', 18)}</span></button>
    ${sec(
      '邮件',
      ms.map((m) => li('open', m.id, av(m.from), hl(m.sub, q), `${m.from} · ${hl(m.sum, q)}`))
    )}
    ${sec(
      'Teams',
      cs.map((c) => {
        const x = c.msgs.findLast((x) => has(x[2])) || c.msgs.at(-1)
        return li('team', c.id, teamAv(c), hl(c.name, q), `${x[0]}：${hl(x[2], q)}`)
      })
    )}
    ${sec(
      '附件',
      fs.map((f) =>
        li(
          'file',
          f[0],
          `<span class="av sys">${ic(/xlsx/.test(f[0]) ? 'file-spreadsheet' : 'file-text', 20)}</span>`,
          hl(f[0], q),
          mail(f[1]).from + ' 的邮件'
        )
      )
    )}
    ${sec(
      '人',
      ps.map((n) => li('person', n, av(n), hl(n, q), PEOPLE[n].org))
    )}
    ${sec(
      '事项',
      ts.map((t) =>
        li(
          'matter',
          t.t,
          `<span class="av sys">${ic('list-checks', 20)}</span>`,
          hl(t.t, q),
          `${t.st} · ${t.sum}`
        )
      )
    )}
    ${ms.length + cs.length + fs.length + ps.length + ts.length ? '' : `<p class="f2" style="margin-top:26px">没有找到「${esc(q)}」。换个词，或者直接问助手。</p>`}`
}
ACT.sfill = (t) => {
  $('#sq').value = t
  renderSearch()
}
ACT.sclr = () => {
  $('#sq').value = ''
  renderSearch()
  $('#sq').focus()
}
ACT.sask = () => {
  const q = $('#sq').value.trim()
  openAsk($('#sbtn'), { tab: 'search', t: '搜索' })
  runAsk(q)
}

// ── 简报、事项 ───────────────────────────────────────
ACT.report = (id) => {
  const r = REPORTS.find((x) => x.id === id)
  push(
    `<header class="pnav">${backBtn}<button class="gb glass" data-a="askHere" aria-label="问助手">${bot(26)}</button></header><div class="scroll"><div class="s f3">${r.by} · ${r.at}</div><div class="title" style="margin:2px 0 14px">${r.t}</div><p style="font-size:19px;line-height:29px">${r.lead}</p>${r.body.map(([h, t]) => `<h2>${h}</h2><p style="line-height:28px">${t}</p>`).join('')}</div>`
  )
}
ACT.matter = (n) => {
  const t = MATTERS.find((x) => x.t === n)
  push(
    `<header class="pnav">${backBtn}<button class="gb glass" data-a="askHere" aria-label="问助手">${bot(26)}</button></header><div class="scroll"><div class="s f3">事项 · ${t.st}</div><div class="title" style="margin:2px 0 14px">${t.t}</div><p>${t.sum}</p><h2>任务</h2>${t.todo.map(([x, d]) => `<button class="li" data-a="tick" aria-pressed="${!!d}"><span style="color:${d ? 'var(--accent)' : 'var(--fg3)'}">${ic(d ? 'circle-check' : 'circle', 23)}</span><span class="grow ${d ? 'f3' : ''}">${x}</span></button>`).join('')}<p class="xs f3" style="margin-top:22px">规划、合并和里程碑在 Mac 上编排。</p></div>`
  )
}
ACT.tick = (v, el) => {
  const on = el.getAttribute('aria-pressed') !== 'true'
  el.setAttribute('aria-pressed', on)
  el.innerHTML = `<span style="color:${on ? 'var(--accent)' : 'var(--fg3)'}">${ic(on ? 'circle-check' : 'circle', 23)}</span><span class="grow ${on ? 'f3' : ''}">${el.textContent}</span>`
}

// ── 设置 ─────────────────────────────────────────────
const ACCENTS = [
  ['陶土', '#be4e18', '#f2925c'],
  ['钴蓝', '#2f62c9', '#8fb3ff'],
  ['青绿', '#0f766e', '#5fc9be'],
  ['玫红', '#b83268', '#f28cb4'],
  ['石板灰', '#55616f', '#a9b6c6'],
  ['橄榄', '#5f6b22', '#b9c76a'],
  ['琥珀', '#93610a', '#e0b04e'],
  ['翡翠', '#23764a', '#6cc493'],
  ['紫罗兰', '#7048b8', '#b79af0']
]
const sw = (k, on, t, s = '') =>
  `<button class="li" role="switch" data-a="sw" data-v="${k}" aria-checked="${!!on}"><span class="grow">${t}${s ? `<span class="xs f3" style="display:block">${s}</span>` : ''}</span><i class="sw" aria-checked="${!!on}"></i></button>`
const setHtml = () => `
  <header class="pnav">${backBtn}<b>设置</b><span style="width:44px"></span></header>
  <div class="scroll" style="padding-bottom:60px">
    <div class="set" style="margin-top:8px"><div class="li">${av('我', 44)}<span class="grow"><b>我的 Mac</b><span class="s" style="display:block;color:${S.off ? 'var(--crit)' : 'var(--ok)'}">${S.off ? '不在线，上次同步 7:58' : '在线，1 分钟前同步'}</span></span></div></div>
    <div class="set" style="margin-top:12px"><button class="li" data-a="unpair"><span class="grow">断开这台 Mac</span><span class="f3">${ic('monitor', 20)}</span></button></div>
    <p class="cap">推送</p>
    <div class="set">${sw('mail', S.push.mail, '需要处理的重要邮件', '同一会话的新邮件更新原来那条')}${sw('appr', S.push.appr, '等你批准的事')}${sw('team', S.push.team, 'Teams 里等你回的', '单聊、@你和直接问你的，不推闲聊')}${sw('meet', S.push.meet, '会前 10 分钟')}${sw('night', S.push.night, '夜里不逐条推', '0 点到 7 点的，早上合成一条')}</div>
    <p class="cap">外观</p>
    <div class="set" style="padding:12px 16px"><div class="seg">${[
      ['', '跟随系统'],
      ['light', '浅色'],
      ['dark', '深色']
    ]
      .map(
        ([k, t]) =>
          `<button data-a="theme" data-v="${k}" aria-pressed="${(document.documentElement.dataset.theme || '') === k}">${t}</button>`
      )
      .join('')}</div>
      <div class="acc">${ACCENTS.map(([n], i) => `<button data-a="accent" data-v="${i}" aria-label="${n}" aria-pressed="${(S.accent || 0) === i}"><i style="--c:${ACCENTS[i][1]}"></i></button>`).join('')}</div></div>
    <p class="cap">安全</p>
    <div class="set">${sw('face', S.push.face, '面容解锁', '打开 App 和批准发送前验证')}</div>
    <p class="cap">原型：切换到不同情况</p>
    <div class="set">${sw('off', S.off, 'Mac 不在线')}${sw('soon', S.soon, '10 分钟后有会')}${sw('calm', S.calm, '减弱动态效果')}
      ${[
        ['new', '来两封新邮件', 'mail'],
        ['lock', '看锁屏推送', 'lock'],
        ['setup', '走一遍首次连接', 'smartphone'],
        ['clear', '把今天都处理完', 'circle-check'],
        ['reset', '全部重来', 'refresh-cw']
      ]
        .map(
          ([k, t, i]) =>
            `<button class="li" data-a="demo" data-v="${k}"><span class="grow">${t}</span><span class="f3">${ic(i, 20)}</span></button>`
        )
        .join('')}</div>
    <p class="cap">模型、连接器、自定义助手和其他设置在 Mac 上改。</p>
  </div>`
ACT.prefs = () => push(setHtml(), { set: 1 })
const redrawSet = () => {
  const p = P.find((x) => x.set)
  if (!p) return
  const y = $('.scroll', p.el).scrollTop
  p.el.innerHTML = setHtml()
  $('.scroll', p.el).scrollTop = y
}
ACT.sw = (k) => {
  if (k in S.push) S.push[k] = !S.push[k]
  else setDemo(k, !S[k])
  redrawSet()
}
ACT.theme = (k) => {
  if (k) document.documentElement.dataset.theme = k
  else delete document.documentElement.dataset.theme
  redrawSet()
  renderNote()
}
ACT.accent = (i) => {
  S.accent = +i
  const [, l, d] = ACCENTS[i]
  document.documentElement.style.setProperty('--accent', `light-dark(${l}, ${d})`)
  document.documentElement.style.setProperty('--fill', l)
  redrawSet()
}
