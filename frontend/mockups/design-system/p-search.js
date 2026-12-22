// 搜索：⌘K 面板和「在标签页中打开」是同一个界面，照 feat/search-panel 分支的 SearchSurface 画。
// 示例里的「今天」是 2026-12-21，周一。
const SK = [['mail', '邮件', 'mail'], ['teams', 'Teams', 'message-square'], ['matter', '事项', 'briefcase'], ['file', '文件', 'file-text'], ['person', '联系人', 'user']]
const SOPEN = { mail: '打开邮件', teams: '打开对话', matter: '打开事项', file: '打开文件', person: '打开联系人' }
const D0 = Date.UTC(2026, 11, 21), iso = (n) => new Date(D0 - n * 864e5).toISOString().slice(0, 10)
const AGO = { 昨天: 1, 周日: 1, 周六: 2, 周五: 3, 周四: 4, 周三: 5, 周二: 6 }
const dateOf = (t) => { const m = /(\d+) 月 (\d+) 日/.exec(t); return m ? `2026-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : iso(AGO[Object.keys(AGO).find((k) => t.startsWith(k))] || 0) }
const ym = (m) => (m.slice(0, 4) === '2026' ? '' : m.slice(0, 4) + '年') + +m.slice(5, 7) + '月'
const fullD = (d) => (d ? ym(d) + +d.slice(8) + '日' : ''), dayD = (d) => `${+d.slice(8)}日 周${'日一二三四五六'[new Date(d + 'T00:00Z').getUTCDay()]}`
// 往前补几个月的旧邮件，月份刻度才有东西可看
const OLD = ['发布清单，第一版', '供应商报价对比', '首页文案初稿', '周会纪要', '演示间预算，第一版', '接口限流说明', '客户访谈记录', '合同条款修改意见', '招聘进度', '发布范围讨论', '价格页英文版', '安全问卷模板']
const OLDM = [6, 9, 4, 7, 2, 5, 0, 3, 8, 1, 2]
const oldMails = OLDM.flatMap((n, i) => Array.from({ length: n }, (_, j) => { const w = PEOPLE[(i * 3 + j) % PEOPLE.length].name, d = iso(24 + i * 30 + j * 3), t = OLD[(i * 5 + j) % OLD.length]
  return { kind: 'mail', id: `x${i}-${j}`, w, t, x: `${w} 把「${t}」发给了大家，请在周五前回复意见。`, d, to: 'go:mail:m1', file: j === 3 ? '会议附件.pdf' : '' } }))
const sall = () => [
  ...MAILS.map((x) => ({ kind: 'mail', id: x.id, w: x.from, t: x.sub, x: x.pre || '', d: dateOf(x.time), body: x.body, att: x.att, th: x.th && [...x.th.map(([w, t, s]) => [w, dateOf(t), s]), [x.from, dateOf(x.time), x.pre]].reverse(), to: 'go:mail:' + x.id, tab: 'tab:mail:' + x.id, second: ['回复', 'reply:' + x.id] })), ...oldMails,
  ...TEAMS.flatMap((c) => c.msgs.filter((m) => m[2] && m[0]).map((m, i) => ({ kind: 'teams', id: c.id + i, w: m[0], t: m[2], x: c.name, chat: c, d: dateOf(m[1]), to: 'go:teams:' + c.id, second: ['回复', 'go:teams:' + c.id] }))),
  ...MATTERS.map((x) => ({ kind: 'matter', id: x.id, w: x.no, t: x.name, x: x.sum, items: x.items, d: dateOf(x.upd), to: 'go:matters:' + x.id, tab: 'tab:matters:' + x.id })),
  ...FILES.map((x) => ({ kind: 'file', id: x.id, w: x.by || ME, t: x.name, x: x.dir, d: dateOf(x.time), to: 'go:library:' + x.id, tab: 'tab:library:' + x.id, second: ['在访达中显示', 'toast:在访达中显示'] })),
  ...PEOPLE.map((x) => ({ kind: 'person', id: x.id, w: x.name, t: x.name, x: [x.org, x.mail].filter(Boolean).join(' · '), d: '', to: 'go:contacts:' + x.id, second: ['写邮件', 'compose'] }))]
const CMDS = () => [['当前页面', [...(S.d === 'mail' ? [['回复', '', 'reply:' + S.id.mail], ['归档', 'E', 'toast:已归档'], ['重新分析这封', '', 'toast:正在重新分析']] : []), ...(S.d === 'matters' ? [['运行一轮跟进', '', 'mrun'], ['记进展', 'P', 'mprog']] : []), ...(S.d === 'calendar' ? [['加入会议「客户访谈」', '', 'toast:在 Teams 中打开会议'], ['今天', 'T', 'cday:0'], ['选择日期…', '', 'dlg:cpick'], ...['日', '周', '月', '列表', '周期会议'].map((v, i) => [`切到${v}${i < 3 ? '视图' : ''}`, 'G ' + 'DWMAR'[i], 'rad:cv:' + v])] : []), ...(S.d === 'today' ? [['重新读取没读出来的部分', '', 'toast:正在重新读取…']] : []), ...(P[S.d].tabs ? [['关闭当前标签', '⌘W', 'close:' + S.id[S.d]], ['关闭其他标签', '', 'tabonly:' + S.id[S.d]]] : []), ['收起列表', '[', 'fold']].filter((x) => x[2])], ['跳转', RAIL.filter((d) => d.length > 1).map((d) => ['跳转到 ' + P[d].name, '', 'go:' + d])], ['通用', [['写邮件', '⌘N', 'compose'], ['新对话', '⌥⌘N', 'newchat'], ['新建事项', '', 'dlg:newmatter'], ['新建日程', '', 'dlg:event:new'], ['快速添加', '⌃⌥⌘A', 'dlg:quick'], ['立即同步', '⌘R', 'toast:已触发同步'], ['切换深色和浅色', '', 'theme:' + (isDark() ? 'light' : 'dark')], ['打开通知中心', '', 'bell'], ['全部通知标为已读', '', 'nread'], ['去批准：发送给 Ada Lin 的回复', '', 'go:chats:a8'], ['重启后台服务', '', 'toast:正在重启后台服务…'], ['快捷键', '?', 'dlg:keys'], ['发送反馈', '', 'dlg:feedback']]], ['设置', P.settings.items().map((x) => ['设置：' + x.name, '', 'go:settings:' + x.id])], ['对话和报告', [...CHATS.map((c) => [c.name, '', 'go:chats:' + c.id]), ...REPORTS.map((r) => [r.name, '', 'go:reports:' + r.id])]]]
const cmds = () => { const [now, ...rest] = CMDS(); return [now, ...(PQ.last ? [[`上次搜索：${esc(PQ.last)}`, [['保存这个搜索', '', 'psave'], ['把找到的邮件全部标为已读', '', 'toast:已全部标为已读'], ['重新分析找到的邮件', '', 'toast:已提交重新分析']]]] : []), ...rest.slice(0, -2), ['已保存的搜索', PQ.saved.map((q) => [q, '', 'pset:' + q])], ...rest.slice(-2)] }
const PQ = { q: '', last: '', view: 'all', pick: '', open: {}, weak: false, ai: '', page: false, hist: ['发布清单', 'from:ada 预算', '付款周期'], saved: ['带附件的供应商邮件'] }
const CONDS = [[/from:(\S+)/i, (m) => '来自' + m[1], (x, m) => x.w.toLowerCase().includes(m[1].toLowerCase())], [/上周/, () => '上周，12月14日至20日', (x) => x.d >= '2026-12-14' && x.d <= '2026-12-20'], [/(\d+)月/, (m) => `2026年${m[1]}月`, (x, m) => x.d.startsWith('2026-' + m[1].padStart(2, '0'))], [/(有附件|has:attachment)/, () => '有附件', (x) => x.att || x.file || x.kind === 'file']]
const hl_ = (t, q, c = 'sx-hit') => { const i = q ? t.toLowerCase().indexOf(q) : -1; return i < 0 ? esc(t) : esc(t.slice(0, i)) + `<mark class="${c}">${esc(t.slice(i, i + q.length))}</mark>` + esc(t.slice(i + q.length)) }
let PR = [], PX = {}
function psearch() {
  const raw = PQ.q.trim(), cs = CONDS.map(([r, l, f]) => { const m = r.exec(raw); return m && { raw: m[0], l: l(m), f: (x) => f(x, m) } }).filter(Boolean)
  const q = cs.reduce((s, c) => s.replace(c.raw, ''), raw).trim().toLowerCase(), pool = sall().filter((x) => cs.every((c) => c.f(x)))
  const hit = (x) => (x.w + ' ' + x.t + ' ' + x.x + ' ' + (x.body || []).join('')).toLowerCase().includes(q), inFile = (x) => !hit(x) && [x.file, ...(x.att || [])].join(' ').toLowerCase().includes(q)
  const hits = pool.filter((x) => hit(x) || inFile(x)), main = hits.filter((x) => !inFile(x) || PQ.weak), weak = hits.filter(inFile).length
  const rank = (x) => ((x.t.toLowerCase().includes(q) ? (x.kind === 'person' ? 1.4 : 1) : x.w.toLowerCase().includes(q) ? 0.9 : 0.6)) * (x.d ? 0.5 + 0.5 * 0.5 ** ((D0 - Date.parse(x.d)) / 864e5 / 90) : 1)
  const all = main.filter((x) => x.kind !== 'person').sort((a, b) => (a.d < b.d ? 1 : -1)), similar = sall().filter((x) => x.d && !hits.some((h) => h.id === x.id) && !x.id.startsWith('x')).slice(0, 5)
  return { q, cs, main, weak, all, similar, best: main.length >= 8 ? [...main].sort((a, b) => rank(b) - rank(a)).slice(0, 3) : main.filter((x) => x.kind === 'person') }
}
const sicon = (x) => (x.kind === 'person' ? av(x.w, 'xs') : ic(SK.find((k) => k[0] === x.kind)[2], 15))
const srow = (key, x, q, date, rep) => { const side = x.kind === 'teams' ? x.x : x.t.toLowerCase().includes(q) && q ? '' : x.file && q && x.file.toLowerCase().includes(q) ? `${x.file}：${x.x}` : x.x, th = x.th?.length > 1 ? x.th : null, on = key === PQ.pick; PR.push(key); PX[key] = { to: x.to, x }
  return `<div class="sx-row ${rep ? 'dim' : ''}" role="option" aria-selected="${on}" data-pi="${key}">${sicon(x)}<span class="cut">${x.kind === 'person' ? '联系人' : hl_(x.w, q)}</span><span class="flex sx-m"><span class="cut ${rep ? '' : 't'}" ${side && !rep ? 'style="flex:none;max-width:66%"' : ''}>${hl_(x.t, q)}</span>${th ? `<button class="sx-th" data-a="pth:${key}" aria-expanded="${!!PQ.open[key]}" aria-label="展开会话，共 ${th.length} 封">${th.length}${ic('chevron-right', 11)}</button>` : ''}${side && !rep ? `<span class="cut">${hl_(side, q)}</span>` : ''}</span><span class="d">${date}</span></div>${th ? `<div class="sx-fold" data-open="${!!PQ.open[key]}"><div>${th.map(([w, d, s]) => `<button class="sx-row sm" data-a="popento:${x.to}"><span></span><span class="cut">${w}</span><span class="cut f2">${esc(s)}</span><span class="d">${fullD(d)}</span></button>`).join('')}</div></div>` : ''}` }
const shead = (t, m = '') => `<h2 class="sx-h" ${m ? `data-month="${m}"` : ''}><span>${t}</span></h2>`
const crow = (c, i, noteT = '') => { const k = 'c' + i; PR.push(k); PX[k] = { cmd: c[2] }; return `<div class="sx-row cmd" role="option" aria-selected="${k === PQ.pick}" data-pi="${k}"><span class="cut"><span class="t">${c[0]}</span>${noteT ? `<span style="margin-left:12px">${noteT}</span>` : ''}</span><kbd>${c[1] || ''}</kbd></div>` }
function preview(x, q) {
  const m = (t) => hl_(t, q, 'sx-mark'), p = (l) => l.map((t) => `<p class="sx-p">${m(t)}</p>`).join('')
  const body = x.kind === 'teams' ? x.chat.msgs.filter((y) => y[0] && y[2]).map((y) => `<div class="flex sx-c">${av(y[0], 'sm')}<div><div class="s f3">${y[0]}</div><div class="f2">${m(y[2])}</div></div></div>`).join('')
    : x.kind === 'matter' ? p([x.x]) + `<ul class="sx-ul">${x.items.map((y) => `<li class="${y[3] ? 'f3' : 'f2'}"><i data-on="${!!y[3]}">${y[3] ? ic('check', 10) : ''}</i>${m(y[0])}</li>`).join('')}</ul>`
    : x.kind === 'person' ? `<h3 class="s f3" style="margin:20px 0 4px;font-weight:400">最近往来</h3>` + MAILS.filter((y) => y.from === x.w).concat(MAILS.slice(4, 6)).slice(0, 5).map((y) => `<button class="sx-pm" data-a="popento:go:mail:${y.id}"><span class="cut">${esc(y.sub)}</span><span class="xs f3">${fullD(dateOf(y.time))}</span></button>`).join('')
    : p(x.body || [x.x]) + (x.att || (x.file ? [x.file] : [])).map((f) => `<p class="flex s f2" style="gap:6px;margin-top:12px">${ic('paperclip', 13)}${m(f)}</p>`).join('')
  return `<div class="sx-pb">${x.kind === 'person' ? `<div style="margin-bottom:12px">${av(x.w, 'lg')}</div>` : ''}<h2>${x.kind === 'teams' ? esc(x.x) : m(x.t)}</h2><p class="s f3">${x.kind === 'person' ? esc(x.x) : x.kind === 'file' ? esc(x.x) : x.w}${x.d ? `<span style="margin-left:12px">${fullD(x.d)}</span>` : ''}</p>${body}</div><div class="flex sx-pf">${btn('打开', 'popen')}${x.second ? btn(x.second[0], 'popento:' + x.second[1], 'quiet') : ''}</div>`
}
function pdraw(top) {
  const box = $('.sx'); if (!box) return
  const raw = PQ.q.trim(), cmd = /^[/、／]/.test(raw), r = psearch(), q = r.q; let hd = '', body = '', rail = '', aside = '', foot = ''
  PR = []; PX = {}; const keepTop = $('.sx-l', box)?.scrollTop || 0
  const paint = () => {
    PR = []; body = ''; aside = ''; rail = ''; hd = ''
    if (cmd) { const f = raw.slice(1).trim().toLowerCase(); let i = 0
      body = cmds().map(([g, l]) => { const h = l.filter((c) => c[0].toLowerCase().includes(f)); return h.length ? `<h2 class="sx-h st">${g}</h2>` + h.map((c) => crow(c, i++)).join('') : '' }).join('') || '<p class="sx-n">没有这个命令</p>'
    } else if (!raw) {
      hd = PQ.hist.length ? `<div class="flex sx-hs">${PQ.hist.map((h) => `<span class="it flex"><button class="cut" data-a="pset:${esc(h)}">${esc(h)}</button><span class="acts">${ib('x', '从最近搜索移除', 'phx:' + h, 'data-sm')}</span></span>`).join('')}</div>` : ''
      const seen = S.hist.slice().reverse().filter((h, i, a) => h.id && P[h.d].tabs && a.findIndex((y) => y.d === h.d && y.id === h.id) === i).slice(0, 6)
      const rec = seen.map((h) => sall().find((x) => x.to === `go:${h.d}:${h.id}`) || { kind: 'chat', w: P[h.d].name, t: labelOf(h.d, h.id), x: '', d: '', to: `go:${h.d}:${h.id}` })
      body = shead('最近打开') + rec.map((x, i) => x.kind === 'chat' ? (PR.push('r' + i), PX['r' + i] = { to: x.to, open: '打开对话' }, `<div class="sx-row" role="option" aria-selected="${PQ.pick === 'r' + i}" data-pi="r${i}">${ic('messages-square', 15)}<span class="cut">${x.w}</span><span class="t cut">${esc(x.t)}</span></div>`) : srow('r' + i, x, '', fullD(x.d))).join('')
        + `${shead('命令')}<p class="sx-n s">输入 <kbd>/</kbd> 查看全部命令，后面接几个字可以筛选，例如：</p><div class="flex wrap" style="gap:6px;padding:0 12px">${['写邮件', '新建日程', '立即同步', '切换深色和浅色'].map((n) => `<button class="sx-hint" data-a="pset:/${n}"><span class="f3">/</span>${n}</button>`).join('')}</div>`
    } else {
      const exact = r.main.length + r.weak > 0, views = [exact ? ['all', '全部', r.main.length] : ['all', '意思相近', r.similar.length], ...SK.map(([k, l]) => [k, l, r.main.filter((x) => x.kind === k).length]).filter((v) => v[2] || v[0] === PQ.view), ...(exact && r.similar.length ? [['similar', '意思相近', r.similar.length]] : []), ...(PQ.ai ? [['ai', 'AI 回答', '']] : [])]
      PV = views.map((v) => v[0]); if (!PV.includes(PQ.view)) PQ.view = 'all'
      if (exact || PQ.ai) hd = `<div class="sx-tabs" role="tablist" aria-label="结果类型"><span class="sx-pill"></span>${views.map(([k, l, n]) => `<button role="tab" class="sx-tab" aria-selected="${PQ.view === k}" data-a="pk:${k}">${l}${n === '' ? '' : `<span class="n">${n}</span>`}</button>`).join('')}</div>`
      const c1 = PQ.view === 'all' && raw.length >= 2 && CMDS().slice(1, 3).flatMap((g) => g[1]).find((c) => c[0].toLowerCase().startsWith(raw.toLowerCase()))
      if (c1) body += `<div style="padding-top:8px">${crow(c1, 'in', '命令')}</div>`
      if (PQ.view === 'ai') body += `<div class="sx-ans" aria-live="polite">${PQ.ai === 'run' ? '<span class="sx-think">正在读找到的邮件</span>' : ['发布清单还剩两处没定：新手引导是否晚一周，价格页英文版是否等法务。', '两处都要在周四下午锁定排期前给出答复。', '其余条目已经和研发对过。'].map((t) => `<p>${t}</p>`).join('')}</div>` + (PQ.ai === 'run' ? '' : shead('依据') + sall().slice(0, 3).map((x, i) => srow('a' + i, x, '', fullD(x.d))).join(''))
      else if (PQ.view === 'similar' || !exact) body += (exact ? '' : `<button class="sx-ask" data-a="pai">${ic('sparkles', 15)}让 AI 读邮件回答这个问题<kbd>⌘↩</kbd></button>`) + shead(exact ? '没有出现搜索词，但内容相关' : '没有包含这些词的内容，以下意思相近') + r.similar.map((x, i) => srow('s' + i, x, '', fullD(x.d))).join('')
      else {
        const best = PQ.view === 'all' ? r.best : [], line = PQ.view === 'person' ? r.main.filter((x) => x.kind === 'person') : r.all.filter((x) => PQ.view === 'all' || x.kind === PQ.view), ms = [...new Set(line.map((x) => x.d.slice(0, 7)))]
        if (best.length) body += shead('最佳匹配') + best.map((x, i) => srow('b' + i, x, q, fullD(x.d))).join('')
        let i = 0
        body += ms.map((m) => (m ? shead(ym(m), m) : '<div style="height:8px"></div>') + line.filter((x) => x.d.slice(0, 7) === m).map((x) => srow('t' + i++, x, q, x.d ? dayD(x.d) : '', best.some((b) => b.id === x.id))).join('')).join('')
        if (PQ.view === 'all' && r.weak) body += `<button class="sx-weak" data-a="pweak">${PQ.weak ? '隐藏只在附件内容里提到的邮件' : `另有 ${r.weak} 封只在附件内容里提到，显示`}</button>`
        if (ms.length > 1 && ms[0]) { const n = (m) => line.filter((x) => x.d.startsWith(m)).length, pk = Math.max(...ms.map(n)), l = []; for (let y = 2026, m = 12; ; m--) { if (!m) { m = 12; y-- } const k = `${y}-${String(m).padStart(2, '0')}`; l.push(k); if (k <= ms.at(-1)) break }
          rail = l.map((k, i) => `<button class="sx-month" data-a="pm:${k}" data-mk="${k}" ${n(k) ? '' : 'disabled'} title="${ym(k)}，${n(k)} 条" aria-label="跳到${ym(k)}，${n(k)} 条"><i style="width:${n(k) ? 4 + (n(k) / pk) * 18 : 0}px"></i><span>${i && k.endsWith('12') ? '’' + k.slice(2, 4) : +k.slice(5)}</span></button>`).join('') }
        aside = r.similar.slice(0, 3).map((x, i) => { const k = 'z' + i; PX[k] = { to: x.to, x }; return `<div class="sx-row as" role="option" aria-selected="${PQ.pick === k}" data-pi="${k}"><span class="cut">${x.w}</span><span class="cut f2">${esc(x.t)}</span><span class="d">${fullD(x.d)}</span></div>` }).join('')
        if (!line.length && !best.length && !r.weak) body += '<p class="sx-n">这一类没有结果</p>'
      }
    }
  }
  paint(); if (!PX[PQ.pick]) { PQ.pick = PR[0] || ''; paint() }
  const cur = PX[PQ.pick], old = $('.sx-pill', box), from = old && [old.style.width, old.style.transform]
  $('.sx-cs', box).innerHTML = r.cs.filter(() => !cmd).map((c) => `<button class="sx-chip" aria-label="移除条件：${c.l}" data-a="pcx:${c.raw}">${c.l}${ic('x', 12)}</button>`).join('') + (raw && !cmd && !PQ.page ? ib('app-window', '在标签页中打开', 'ppin') : '')
  $('.sx-hd', box).innerHTML = hd; $('.sx-l', box).innerHTML = body; $('.sx-l', box).scrollTop = top === 0 ? 0 : keepTop
  $('.sx-rail', box).innerHTML = rail; $('.sx-rail', box).hidden = !rail
  $('.sx-a', box).hidden = cmd; $('.sx-a', box).innerHTML = (cur?.x ? preview(cur.x, q) : '<div class="grow"></div>') + (aside ? `<section class="sx-late"><h2>意思相近</h2>${aside}</section>` : '')
  $('.sx-f', box).innerHTML = (cur ? `<span><kbd>↩</kbd>${cur.cmd ? '执行' : cur.open || SOPEN[cur.x?.kind] || '打开'}</span>` : '') + (hd.includes('sx-tabs') ? '<span><kbd>⇥</kbd>切换类型</span>' : '') + `<span class="grow"></span>${raw && !cmd ? (PQ.ai === 'run' ? lnk('停止回答', 'pstop') : `<button class="lnk" data-a="pai">问 AI <kbd>⌘↩</kbd></button>`) : raw ? '' : `<button class="lnk" data-a="pset:/">命令 <kbd>/</kbd></button>`}`
  const pill = $('.sx-pill', box), on = $('.sx-tab[aria-selected=true]', box)
  if (pill && on) { if (from) { [pill.style.width, pill.style.transform] = from; pill.offsetWidth } pill.style.width = on.offsetWidth + 'px'; pill.style.transform = `translateX(${on.offsetLeft}px)` }
  pmark()
}
let PV = [], PM = ''
// 刻度跟着列表走；末尾几个月滚不到顶，点的时候以点的月份为准
function pmark() { const l = $('.sx-l'); if (!l) return; let m = PM; if (!m) for (const h of l.querySelectorAll('[data-month]')) { if (!m || h.nextElementSibling.offsetTop - 40 <= l.scrollTop) m = h.dataset.month } document.querySelectorAll('[data-mk]').forEach((b) => (b.dataset.now = b.dataset.mk === m)) }
function palette(page, click) {
  shut(); Object.assign(PQ, { q: page === 'keep' ? PQ.q : '', pick: '', open: {}, page: !!page }); if (page !== 'keep') Object.assign(PQ, { view: 'all', weak: false, ai: '' })
  $('#layer').innerHTML = `${page ? '' : '<div class="sx-veil" data-a="shut"></div>'}<section class="sx ${page ? 'page' : ''} ${click ? 'in' : ''}" role="dialog" aria-label="搜索"><div class="flex sx-i">${ic('search', 18)}<input id="pal-q" maxlength="500" autocomplete="off" placeholder="搜索邮件、对话、事项、文件和人，输入 / 使用命令" aria-label="搜索" value="${esc(PQ.q)}"><span class="flex sx-cs"></span>${page ? ib('x', '关闭搜索标签页', 'shut') : ''}</div><div class="sx-hd"></div><div class="sx-b"><div class="sx-l" role="listbox" aria-label="搜索结果"></div><nav class="sx-rail" aria-label="按月份跳转"></nav><aside class="sx-a" aria-label="预览"></aside></div><footer class="sx-f"></footer></section>`
  if (page) { const r = $('.canvas').getBoundingClientRect(); Object.assign($('.sx').style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }) }
  const e = $('#pal-q'); e.oninput = (v) => { if (v.isComposing) return; PQ.q = e.value; PQ.pick = ''; PQ.open = {}; PQ.ai = ''; PM = ''; pdraw(0) }; pdraw(0); e.focus(); e.select()
  $('.sx-l').addEventListener('scroll', () => { if (PM && !$('.sx-l').dataset.j) PM = ''; delete $('.sx-l').dataset.j; pmark() })
}
D.newtab = () => ({ t: '', b: '' })
const pback = () => $('#pal-q')?.focus()
Object.assign(A, {
  newtab: () => palette(1), ppin: () => palette('keep'),
  pk: (k) => { PQ.view = k; PQ.pick = ''; PQ.open = {}; PM = ''; pdraw(0); pback() }, pset: (...x) => { PQ.q = x.join(':'); PQ.pick = ''; $('#pal-q').value = PQ.q; pdraw(0); pback() }, phx: (...h) => { PQ.hist = PQ.hist.filter((x) => x !== h.join(':')); pdraw(); pback() },
  pcx: (...s) => A.pset(PQ.q.replace(s.join(':'), '').trim()), psave: () => { if (PQ.last) PQ.saved.unshift(PQ.last); shut(); toast('已保存这个搜索') }, pweak: () => { PQ.weak = !PQ.weak; pdraw(); pback() }, pth: (k) => { PQ.open[k] = !PQ.open[k]; const f = $(`[data-pi="${k}"]`); f.nextElementSibling.dataset.open = PQ.open[k]; $('.sx-th', f).setAttribute('aria-expanded', PQ.open[k]) },
  pm: (m) => { const l = $('.sx-l'), h = $(`.sx-l [data-month="${m}"]`), t = l.scrollTop; PM = m; PQ.pick = h.nextElementSibling.dataset.pi; l.scrollTop = h.nextElementSibling.offsetTop - 36; if (l.scrollTop !== t) l.dataset.j = 1; pdraw(); $(`.sx-l [data-month="${m}"] span`).className = 'sx-landed'; pback() },
  pai: () => { if (!PQ.q.trim() || PQ.ai === 'run') return; PQ.ai = 'run'; A.pk('ai'); clearTimeout(A.pai.t); A.pai.t = setTimeout(() => { if (PQ.ai === 'run') { PQ.ai = 'done'; pdraw() } }, 1400) }, pstop: () => { PQ.ai = ''; A.pk('all') },
  popento: (...to) => { shut(); run(to.join(':')) }, popen: (tab) => { const c = PX[PQ.pick]; if (!c) return; const q = PQ.q.trim(); if (q && !c.cmd) { PQ.last = q; PQ.hist = [q, ...PQ.hist.filter((h) => h !== q)].slice(0, 5) } if (c.cmd?.startsWith('pset:')) return run(c.cmd); shut(); run(c.cmd || (tab === 1 && c.x?.tab) || c.to) }
})
document.addEventListener('click', (e) => { const b = e.target.closest('[data-pi]'); if (!b || e.target.closest('[data-a]')) return; const k = b.dataset.pi, c = PX[k]; if (c.cmd || PQ.pick === k || e.metaKey || e.ctrlKey) { PQ.pick = k; A.popen(e.metaKey || e.ctrlKey ? 1 : 0) } else { PQ.pick = k; pdraw(); pback() } })
document.addEventListener('keydown', (e) => {
  if (e.target.id !== 'pal-q' || e.isComposing || e.keyCode === 229) return
  const stop = () => { e.preventDefault(); e.stopPropagation() }
  if (/Arrow(Up|Down)/.test(e.key)) { stop(); const i = PR.indexOf(PQ.pick); PQ.pick = PR[Math.max(0, Math.min(PR.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))] || ''; pdraw(); $('.sx-l [aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }
  else if (e.key === 'Tab') { e.preventDefault(); if ($('.sx-tabs')) A.pk(PV[(PV.indexOf(PQ.view) + (e.shiftKey ? PV.length - 1 : 1)) % PV.length]) } else if (e.key === 'Enter') { stop(); e.metaKey || e.ctrlKey ? A.pai() : A.popen() }
  else if (e.key === 'Escape' && PQ.q) { stop(); A.pset('') }
}, true)
