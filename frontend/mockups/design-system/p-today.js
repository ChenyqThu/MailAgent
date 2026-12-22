// 决策卡：今日页用完整版，事项页用紧凑版。同一叠卡，两处共用。
const KIND = { review: ['file-pen', '审阅改动'], reminder: ['bell', '处理提醒'], answer: ['message-circle-question-mark', '回答问题'], approve: ['shield-check', '批准动作'], start: ['circle-play', '开始建议'], close: ['circle-check', '确认关闭'] }
// 选项：[文字, 是否推荐, 点了去哪里]；没有去处的就是作答
const DECK = [
  { id: 'd1', kind: 'approve', m: '周报助手', src: '智能体运行在等批准', ago: '12 分钟前', t: '发一封邮件给 Ada Lin', lines: ['要执行：发送邮件', '由「定时」触发 · 13:42'], opts: [['打开审批卡', 1, 'go:chats:a1']] },
  { id: 'd2', kind: 'review', m: 'Q1 发布', src: '助手提议的修改', ago: '1 小时前', t: '把截止日改到 12 月 24 日，并增加一个行动项', lines: ['Q1 发布', '2 项变更 · 置信度 86%'], opts: [['接受', 1], ['不采纳'], ['去事项页逐项看', 0, 'review:t1']] },
  { id: 'd3', kind: 'answer', m: '演示间预算', src: '行动项在等回答', ago: '2 小时前', t: '比较两版预算明细', lines: ['显示屏的保修按两年还是三年算？'], opts: [['按两年'], ['按三年', 1], ['两种都列出来']], ask: 1 },
  { id: 'd4', kind: 'start', m: '新事项', src: '助手建议 · 来自邮件', ago: '3 小时前', t: '回复客户访谈的时间', lines: ['新事项：客户访谈', 'Grace 在等确认周一下午的时间', '下一步：确认 3:30 是否可行'], opts: [['交给助手', 1], ['我来做'], ['不需要'], ['稍后']] },
  { id: 'd5', kind: 'reminder', m: '供应商合同续签', src: '事项提醒', ago: '今天', t: '供应商合同续签', lines: ['今天到期，对方还没有确认付款周期'], opts: [['处理完了'], ['改期'], ['忽略'], ['去事项页', 0, 'go:matters:t3']] },
  { id: 'd6', kind: 'close', m: '安全问卷', src: '助手提议关闭', ago: '昨天', t: '这 2 件任务可以关闭了吗？', lines: ['补第 12 到 18 题', '结果已经看过，之后没有新动静'], opts: [['全部关闭', 1], ['不用了'], ['逐个看', 0, 'go:matters:t5']] },
  { id: 'd7', kind: 'approve', m: '给法务的说明', src: '对话在等批准', ago: '昨天', t: '修改「合同」文件夹里的文件', lines: ['这个动作会修改或删除数据'], dead: '无法确认还能不能批准：助手服务没有响应', opts: [['重试', 1, 'toast:重新读取']] }
]
const DK = { q: DECK.map((d) => d.id), done: [], msg: '' }
const front = () => DECK.find((d) => d.id === DK.q[0])
const P_deck = (mini) => {
  const c = front(), n = DK.q.length, h = DK.done.length
  const head = `<div class="flex xs f2 dkh">${ic('sparkles', 14)}<span class="b">${!n ? '没有事情在等' : h ? `已处理 ${h} · 还剩 ${n}` : `${n} 件事需要我`}</span><span class="grow"></span><span role="status">${esc(DK.msg)}</span></div>`
  if (!c) return head + empty('没有事情在等', h ? `今天已处理 ${h} 件，新的决策卡会出现在这里` : '新的决策卡会出现在这里')
  const rec = c.opts.find((o) => o[1]), rest = c.opts.filter((o) => o !== rec), k = KIND[c.kind]
  const i = (o) => c.opts.indexOf(o)
  return `${head}<div class="deck" tabindex="0" id="deck">${n > 2 ? '<i class="b2"></i>' : ''}${n > 1 ? '<i class="b1"></i>' : ''}<article class="card" data-drag>
    <div class="flex xs f3">${ic(k[0], 14)}<span class="f2 b">${k[1]}</span><span class="cut grow">${c.m} · ${c.src} · ${c.ago}</span></div>
    <h3>${c.t}</h3>${c.lines.map((l) => `<p class="s f2">${l}</p>`).join('')}${c.dead ? `<p class="s crit" style="margin-top:6px">${c.dead}</p>` : ''}
    <div class="flex wrap" style="margin-top:14px">${rec ? `<button class="btn pri" data-a="dk:${i(rec)}">${rec[0]}<span class="xs">推荐 ↩</span></button>` : ''}${rest.slice(0, mini ? 1 : 9).map((o) => `<button class="btn" data-a="dk:${i(o)}">${o[0]}<kbd class="f3">${i(o) + 1}</kbd></button>`).join('')}${mini && rest.length > 1 ? mib('ellipsis', '更多', 'dkmore') : ''}<span class="grow"></span>${c.ask ? btn('改一下 <kbd class="f3">E</kbd>', 'dkfocus', 'quiet') : ''}${btn('放一边 <kbd class="f3">S</kbd>', 'dkside', 'quiet')}</div>
    ${c.ask ? `<div style="margin-top:10px">${inp('dk-ask', '或者写一句给助手的话，回车交给助手')}</div>` : ''}
    <p class="hint s b" hidden></p></article></div>
    ${mini ? '' : `<p class="xs f3" style="margin-top:12px">J K 切换 · 拖动牌面：${rec ? `向右${rec[2] ? '打开' : '作答'}，` : ''}向左放一边${n > 3 ? `　后面还有 ${n - 3} 张` : ''}</p>`}`
}
M.dkmore = () => front().opts.filter((o) => !o[1]).slice(1).map((o) => [o[0], 'dk:' + front().opts.indexOf(o), { k: front().opts.indexOf(o) + 1 }])
Object.assign(A, {
  dk: (i) => { const c = front(), o = c?.opts[+i]; if (!o) return; shut(); if (o[2]) return run(o[2]); dkTake(`已选「${o[0]}」 · Z 撤销`, o[0]) },
  dkside: () => front() && dkTake('放一边 · Z 撤销', '放一边'), dkfocus: () => $('#dk-ask')?.focus(),
  dkundo: () => { const l = DK.done.pop(); if (!l) DK.msg = '没有可以撤销的作答'; else { DK.q.unshift(l[0]); DK.msg = `已撤销：「${l[1]}」，卡片回到最前` } refresh() }
})
const dkTake = (msg, label) => { DK.done.push([DK.q.shift(), label]); DK.msg = msg; refresh(); $('#deck')?.focus({ preventScroll: true }) }
const dkTurn = (n) => { n > 0 ? DK.q.push(DK.q.shift()) : DK.q.unshift(DK.q.pop()); refresh(); $('#deck')?.focus({ preventScroll: true }) }
const dkKeys = (e) => {
  if (!DK.q.length && e.key !== 'z') return
  const c = front(), k = e.key.toLowerCase()
  if (k === 'j') dkTurn(1); else if (k === 'k') dkTurn(-1); else if (k === 's') A.dkside(); else if (k === 'z') A.dkundo(); else if (k === 'e' && c.ask) (e.preventDefault(), A.dkfocus()); else if (/^[1-9]$/.test(k)) A.dk(k - 1); else if (k === 'enter') { const r = c.opts.findIndex((o) => o[1]); if (r >= 0) A.dk(r) } else return
  return true
}
// 拖动牌面
document.addEventListener('pointerdown', (e) => {
  const c = e.target.closest('[data-drag]'); if (!c || e.target.closest('button,input')) return
  const x0 = e.clientX, rec = front().opts.find((o) => o[1]), h = c.querySelector('.hint'); let dx = 0
  const mv = (v) => { dx = v.clientX - x0; if (dx > 0 && !rec) dx = Math.min(dx, 20); c.style.transition = 'none'; c.style.transform = `translateX(${dx}px) rotate(${dx / 60}deg)`; h.hidden = Math.abs(dx) < 12; const far = Math.abs(dx) > 110; h.textContent = dx > 0 ? (far ? `${rec?.[0]}　${rec?.[2] ? '松手即打开，不会作答' : '松手即作答，Z 可撤销'}` : '再拖远一点') : far ? '放一边　松手即放一边，Z 可撤销' : '再拖远一点' }
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); c.style.transition = ''; c.style.transform = ''; h.hidden = true; if (dx > 110) A.dk(front().opts.indexOf(rec)); else if (dx < -110) A.dkside() }
  addEventListener('pointermove', mv); addEventListener('pointerup', up)
})

const TSEC = [['need', '需要我', 'inbox'], ['doing', '助手正在做', 'bot'], ['meet', '今天的会', 'calendar'], ['mail', '待回邮件', 'mail'], ['due', '临期事项', 'alarm-clock']]
const TMAIL = [
  { id: 'm1', t: 'Q1 发布清单，周四前请确认', who: 'Ada Lin', act: '需要决策', ago: '1 小时前', n: ['Q1 发布清单，周四前请确认', 'Re: Q1 发布清单'] },
  { id: 'm2', t: '演示间预算，第二版', who: 'Ben Ortiz', act: '需要审阅', ago: '3 小时前', n: [] },
  { id: 'm7', t: '客户访谈时间', who: 'Grace Osei', act: '需要回复', ago: '2 天前', n: [] }
]
const tleft = () => TMAIL.filter((m) => !V('noreply.' + m.id))
const TSPLIT = [['确认会议室投影是否可用', '演示间预算', '我来做'], ['给 Dev 发一封催办', '供应商合同续签', '交给助手'], ['订周四的午餐', '新事项：排期会午餐', '我来做']]
const tcount = () => ({ need: DK.q.length, doing: 5, meet: 3, mail: tleft().length + 1, due: 2 })
const act2 = (icon, t, sub, right, a, acts = '', menu = '') => li(`${ic(icon, 16)}<span class="grow"><span class="blk cut">${t}</span><span class="blk xs f3 cut">${sub}</span></span>${acts ? `<span class="acts">${acts}</span>` : ''}<span class="xs f3">${right}</span>`, a, menu)

P.today = {
  name: '今日', icon: 'sun', lw: 220, items: () => TSEC.map(([id, name]) => ({ id, name })), first: 'need', waiting: () => DK.q.length, badge: () => DK.q.length || 0, ask: ['今天先做哪件', '把待回邮件排个先后'],
  title: () => `<span class="b">12 月 21 日　周一</span><span class="s f3">${DK.q.length ? `${DK.q.length} 条等你看一眼` : '没有等你看的'}</span>`,
  list: () => lh('今日', ib('plus', '快速添加 ⌃⌥⌘A', 'tqa')) + `<div class="scroll">${[['需要你', 0, 2], ['今天', 2, 5]].map(([g, a, b]) => `<p class="cap">${g}</p>` + TSEC.slice(a, b).map(([id, n, i], k) => row('today', id, `${ic(i, 16)}<span class="grow"><span class="blk">${n}</span>${id === 'meet' ? '<span class="blk xs f3">下一场 16:30</span>' : id === 'mail' ? '<span class="blk xs f3">最久一封 2 天前</span>' : ''}</span><span class="xs f3">${tcount()[id] || ''}</span>`, 'nav1')).join('')).join('')}</div>`,
  after: (id) => { if (id !== 'need') document.getElementById('sec-' + id)?.scrollIntoView({ block: 'start' }) },
  main: () => {
    const c = tcount(), S1 = (id, name, html, extra = '', n = c[id]) => `<section class="sec" id="sec-${id}"><div class="flex sech"><h2 class="grow">${name}　<span class="f3" style="font-weight:400">${n}</span></h2>${extra}</div>${html}</section>`
    const qa = V('qa') && `<div class="box" style="margin-bottom:14px">${V('qa') === 2 ? TSPLIT.map(([t, m, w], i) => li(`<span class="grow"><span class="blk">${t}</span><span class="blk xs f3">${m}</span></span>${V('sp' + i) ? '<span class="xs f3">已开始</span>' : btn(w, 'tsp:' + i, 'sm')}`)).join('') + `<div class="flex" style="justify-content:flex-end;margin-top:8px">${btn('全部开始', 'tspall', 'sm')}${btn('完成', 'tqa', 'sm pri')}</div>` : `${ta('qa-t', '一行一件事，或者直接写一段话')}<div class="flex" style="justify-content:flex-end;margin-top:8px">${btn('取消', 'tqa', 'quiet sm')}${btn('拆成任务 ⌘↩', 'tsplit', 'pri sm')}</div>`}</div>`
    const brief = V('brief', 1) ? `<section class="box" style="margin-top:12px"><div class="flex"><b class="grow s">今天的简报</b>${lnk('收起', 'rad:brief:')}</div><p class="s f2">需要我 3 件 · 助手建议 2 条 · 今天到期 1 件</p>${[['今天到期', '供应商合同续签', '下一步：等对方确认付款周期', 'go:matters:t3'], ['需要我', '显示屏的保修按两年还是三年算？', '演示间预算 · 下一步：定保修年限', 'dktop:d3'], ['助手建议', '回复客户访谈的时间', '客户访谈 · 下一步：确认 3:30', 'dktop:d4']].map(([k, t, s, a]) => li(`<span class="tag">${k}</span><span class="grow cut">${t}<span class="xs f3">　${s}</span></span>${lnk('打开', a)}`)).join('')}<p class="xs f3" style="margin-top:8px">另有 2 件提醒没有单独通知，已并入。今天的主动预算已用完（20），3 条消息明天继续。</p></section>` : li(`<span class="grow s f2">今天的简报：需要我 3 件 · 助手建议 2 条 · 今天到期 1 件</span><span class="s">展开</span>`, 'rad:brief:1')
    const tl = [['9:00', '跟进助手', '检查 3 件等待中的事项'], ['9:30', '设计评审', '会议'], ['13:42', '周报助手', '起草发布公告初稿'], ['14:49', 'Ada Lin', '待回邮件'], ['now'], ['16:30', '发布同步', '会议'], ['18:00', '供应商合同续签', '今天到期']]
    return `<div class="pg wide">${V('catch', 1) ? note('history', '离开期间的 4 件新事', btn('逐张看', 'go:today:need', 'sm') + btn('知道了', 'rad:catch:', 'quiet sm')) : ''}${brief}
    ${li(`<b>16:30</b><span class="grow">发布同步<span class="xs f3">　还有 36 分钟</span></span><span class="xs f2">在那之前有 ${DK.q.length} 件要拍板</span>${ic('chevron-right', 14)}`, 'go:calendar:e3')}
    <div class="two"><div>
    ${S1('need', '需要我', (qa || '') + P_deck() + `<p class="cap" style="padding-left:0">已失效</p>` + li(`<span class="grow"><span class="blk f2">发一封邮件给 Dev Rao</span><span class="blk xs f3">3 天前 · 审批已过期</span></span>${lnk('打开', 'go:chats:a3')}`), btn('快速添加', 'tqa', 'quiet sm', 'plus'))}
    ${S1('doing', '助手正在做', act2('file-text', 'Q1 发布公告初稿', '日报，今天生成的', '13:42', 'go:reports:p2')
      + '<p class="cap" style="padding-left:0">进行中</p>' + act2('sparkles', '跟进助手 <span class="tag">运行中</span>', '由「排程」触发 · 15:50', '刚刚', 'go:agents:g2') + act2('list-checks', '比较两版预算明细 <span class="tag">排队中</span>', '演示间预算', '2 分钟前', 'go:matters:t2')
      + '<p class="cap" style="padding-left:0">需要留意</p>' + act2('triangle-alert', '补第 12 到 18 题 <span class="tag crit">执行失败</span>', '安全问卷 · 这一轮没做完：找不到问卷附件', '1 小时前', 'go:matters:t5')
      + '<p class="cap" style="padding-left:0">最近结果</p>' + act2('check', '周报助手 <span class="tag">已完成</span>', '由「定时」触发 · 13:42', '2 小时前', 'go:agents:g1'))}
    ${S1('meet', '今天的会', EVENTS.filter((e) => e.day === 0 && e.src === 'mail').map((e) => act2('calendar', e.name, `${hm(e.at)} ${e.at < 15.9 ? '已经开始' : '开始'}`, hm(e.at), 'go:calendar:' + e.id)).join(''))}
    ${S1('mail', '待回邮件', tleft().map((m) => act2('mail', m.t, `${m.who} · ${m.act} · ${m.ago}收到`, '', 'go:mail:' + m.id, btn('去回复', 'treply:' + m.id, 'sm') + mib('ellipsis', '待回邮件操作', 'tmail:' + m.id), 'tmail:' + m.id) + (m.n.length ? disc('tm.' + m.id, `${m.n.length} 封待回邮件`, m.n.map((x) => li(`<span class="grow s">${m.who} · ${x}</span>${lnk('打开', 'go:mail:' + m.id)}${lnk('无需回复', 'toast:已标记无需回复')}`)).join('')) : '')).join('') + act2('message-square', 'Ada Lin', 'Ada Lin: 清单发你邮箱了，两处等你定', '14:52', 'dlg:teamsev', btn('去回复', 'dlg:teamsev', 'sm')), '', `近 7 天 · ${tleft().length + 1} 个线程`)}
    ${S1('due', '临期事项', act2('alarm-clock', '供应商合同续签', '临近截止：今天到期', '今天', 'go:matters:t3') + act2('alarm-clock', '招聘产品设计师', '等待逾期：等候选人确认二面时间', '2 天前', 'go:matters:t4'))}
    </div><aside><section class="sec"><div class="flex sech"><h2>今天的时间线</h2></div>${tl.map(([h, t, s]) => h === 'now' ? '<div class="flex xs acc" style="margin:4px 0"><span>现在 15:54</span><i class="grow" style="border-top:1px solid"></i></div>' : `<div class="flex top0 s" style="padding:6px 0"><span class="f3" style="width:40px">${h}</span><span class="grow"><span class="blk">${t}</span><span class="blk xs f3">${s}</span></span></div>`).join('')}</section></aside></div></div>`
  },
  keys: (e) => { if (document.activeElement?.closest('#deck') || (S.id.today === 'need' && !document.activeElement?.closest('.li') && /[sezjk]|Enter/i.test(e.key))) if (dkKeys(e)) return e.preventDefault(); if (/^[1-5]$/.test(e.key)) go('today', TSEC[e.key - 1][0]) }
}
M.tmail = (id) => [[`这 ${Math.max(1, by(TMAIL, id).n.length)} 封无需回复`, 'tno:' + id, { k: 'E' }]]
Object.assign(A, {
  tqa: () => { S.v.qa = V('qa') ? 0 : 1; if (S.d !== 'today') go('today', 'need'); else refresh(); $('#qa-t')?.focus() }, tsplit: () => { if (!$('#qa-t').value.trim()) return; S.v.qa = 2; refresh() },
  tsp: (i) => { S.v['sp' + i] = 1; refresh() }, tspall: () => { TSPLIT.forEach((_, i) => (S.v['sp' + i] = 1)); refresh(); toast('已开始 3 件') },
  dktop: (id) => { if (!DK.q.includes(id)) return toast('这条已经处理或放到了稍后'); DK.q = [id, ...DK.q.filter((x) => x !== id)]; go('today', 'need'); $('#deck').focus() },
  tno: (id) => { S.v['noreply.' + id] = 1; shut(); refresh(); toast('已标记无需回复', () => { S.v['noreply.' + id] = 0; refresh() }) },
  treply: (id) => { go('mail', id); A.reply('reply') }, review: (t) => { go('matters', t); A.dlg('proposal:' + t) }
})
D.teamsev = () => ({ t: 'Teams 对话证据', w: 560, b: bubbles(TEAMS[0].msgs) + `<div style="margin-top:16px">${cmp('tev', '回复 Ada Lin')}</div>`, f: btn('在 Teams 页打开', 'go:teams:c1') })
D.quick = () => ({ t: '快速添加', b: ta('qd', '一行一件事，或者直接写一段话', '', 5), f: btn('取消', 'undlg', 'quiet') + btn('拆成任务 ⌘↩', 'done:已拆成任务，放在今日页', 'pri') })
