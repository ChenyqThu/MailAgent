const RAIL = ['mail', 'teams', 'matters', 'chats', '|', 'today', 'calendar', 'contacts', 'agents', 'groups', 'reports', 'library', '>', 'ops', 'settings']
const $ = (s) => document.querySelector(s)
const root = document.documentElement
const isDark = () => (root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark'
const labelOf = (d, id) => { const p = P[d]; return p.label ? p.label(id) : p.items ? by(p.items(), id).name : p.name }

// 重画时保留没有提交的输入和光标
function keep(f) {
  const vals = [...document.querySelectorAll('.win input[id],.win textarea[id],#dlg input[id],#dlg textarea[id]')].filter((e) => !e.dataset.live).map((e) => [e.id, e.value])
  const a = document.activeElement, fid = a?.id, sel = a?.selectionStart
  f()
  vals.forEach(([id, v]) => { const e = document.getElementById(id); if (e) e.value = v })
  if (fid && document.activeElement !== a) { const e = document.getElementById(fid); if (e) { e.focus({ preventScroll: true }); try { e.setSelectionRange(sel, sel) } catch {} } }
}
function render(stay) {
  const p = P[S.d], w = $('#win'), top = $('#main').scrollTop, lt = $('#list .scroll')?.scrollTop || 0
  w.classList.toggle('nolist', S.nolist); w.classList.toggle('norail', S.norail)
  w.style.setProperty('--lw', p.lw + 'px')
  if (S.accent === '陶土') { root.style.removeProperty('--accent'); root.style.removeProperty('--accent-fill') } else {
    const h = ACCENTS.find((a) => a[0] === S.accent)[1]
    root.style.setProperty('--accent', `light-dark(${h}, color-mix(in oklab, ${h} 55%, white))`); root.style.setProperty('--accent-fill', h)
  }
  keep(() => {
    $('#tl').innerHTML = `<span class="lights" aria-hidden="true"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></span>
      ${ib('panel-left', S.nolist ? '展开列表 [' : '收起列表 [', 'fold', `aria-expanded="${!S.nolist}"`)}<span class="grow"></span>
      ${ib('arrow-left', '后退 ⌘[（右键看历史）', 'back', S.hi > 0 ? '' : 'disabled')}${ib('arrow-right', '前进 ⌘]', 'fwd', S.hi < S.hist.length - 1 ? '' : 'disabled')}`
    const mid = p.tabs ? `<div class="tabs" role="tablist">${S.tabs[S.d].map((t) => `<div class="tab" data-on="${t === S.id[S.d]}" data-ctx="${enc('tab:' + t)}"><button class="cut" role="tab" aria-selected="${t === S.id[S.d]}" data-a="${enc(`go:${S.d}:${t}`)}">${S.locked.has(t) ? '<span class="dot" title="有没发出的草稿"></span> ' : ''}${V(`keep.${S.d}.${t}`) ? ic('pin', 12) + ' ' : ''}${esc(labelOf(S.d, t))}</button><button class="cx" title="关闭标签页 ⌘W" aria-label="关闭标签页" data-a="${enc('close:' + t)}">${ic('x', 12)}</button></div>`).join('')}${ib('plus', '新标签页 ⌘T', p.newtab || 'palette')}</div>` : '<span class="grow"></span>'
    const pt = p.title?.() || '', pa = p.tools?.() || ''
    $('#ph').hidden = !pt && !pa; $('#ph').innerHTML = pt ? `<div class="ttl">${pt}</div>${pa}` : pa
    const dn = P.today.waiting?.() || 0
    $('#tr').innerHTML = mid + ib('search', '搜索 ⌘K', 'palette') + ib('bell', '通知 ⇧⌘N', 'bell').replace('</button>', (nleft().some(nun) ? '<span class="dot"></span>' : '') + '</button>') + ib('sparkles', (dn ? `问 AI ⌘J，${dn} 件事等你决定` : '问 AI ⌘J'), 'ai', `aria-pressed="${S.ai}"`).replace('</button>', (dn ? '<span class="dot"></span>' : '') + '</button>')
    $('#rail').innerHTML = RAIL.map((d) => d === '|' ? '<span class="gap"></span>' : d === '>' ? '<span class="push"></span>' : `<button data-rail="${d}" data-a="go:${d}" title="${P[d].name}" ${d === S.d ? 'aria-current="page"' : ''}>${ic(P[d].icon, 18)}<span>${P[d].name}</span>${P[d].badge?.() ? (P[d].badge() === true ? '<i class="dot"></i>' : `<i class="num">${P[d].badge()}</i>`) : ''}</button>`).join('')
    $('#list').innerHTML = p.list()
    $('#main').innerHTML = p.main()
    $('#ban').innerHTML = banner()
    applyState()
    const side = p.side?.() || ''
    $('#side').hidden = !side; $('#side').innerHTML = side
    $('#ai').hidden = !S.ai; $('#ai').classList.toggle('float', V('aim') === 'f'); $('#ai').innerHTML = S.ai ? aiPanel() : ''
    if (S.dlg) drawDlg()
  })
  $('#main').scrollTop = stay ? top : 0
  botBtn()
  if ($('#list .scroll')) $('#list .scroll').scrollTop = lt
  $('#strip').innerHTML = `<span class="f2">演示控制</span>${seg('', [['light', '浅色'], ['dark', '深色']], isDark() ? 'dark' : 'light', 'theme')}${seg('', [['a', '全部展开'], ['b', '收起列表'], ['c', '隐藏主菜单']], S.norail ? 'c' : S.nolist ? 'b' : 'a', 'lay')}${seg('ban', [['', '正常'], ['断开', '后台断开'], ['陈旧', '数据陈旧'], ['更新', '有更新']], '')}${mb(curSt() ? '状态：' + curSt()[0] : '看其他状态', 'states')}<button class="btn" data-a="notes">这一页的功能对照</button><span class="f2">示例数据都是编造的</span>`
}
const refresh = () => render(1)

function go(d, id, o = {}) {
  const p = P[d]
  S.v.st = ''
  if (id) {
    if (p.resolve) id = p.resolve(id)
    if (p.tabs && !S.tabs[d].includes(id)) {
      const i = S.tabs[d].indexOf(S.id[d])
      if (o.tab || i < 0 || S.locked.has(S.id[d]) || V(`keep.${d}.${S.id[d]}`)) S.tabs[d].push(id); else S.tabs[d][i] = id
    }
    S.id[d] = id
  }
  p.enter?.(S.id[d])
  const moved = d !== S.d
  S.d = d
  const e = { d, id: S.id[d] }, c = S.hist[S.hi]
  if (!o.replay && (!c || c.d !== e.d || c.id !== e.id)) { S.hist = S.hist.slice(0, S.hi + 1); S.hist.push(e); S.hi++ }
  shut(); if (moved) S.dlg = null, ($('#dlg').innerHTML = '')
  hidePeek(); render(); p.after?.(S.id[d])
}
const jump = (i) => { const e = S.hist[i]; if (e) { S.hi = i; go(e.d, e.id, { replay: 1 }) } }

// 菜单，支持多级
let CUR = []
const entry = (x, path) => {
  if (x === '-') return '<hr>'
  if (typeof x === 'string') return `<p class="cap">${x.slice(1)}</p>`
  const [l, a, o = {}] = x, m = 'c' in o || 'r' in o
  const h = `<button role="${m ? 'menuitemcheckbox' : 'menuitem'}" ${m ? `aria-checked="${!!(o.c ?? o.r)}"` : ''} ${o.s ? `data-sub="${path}" aria-haspopup="menu"` : `data-a="${enc(a || '')}"`} ${'c' in o ? 'data-stay' : ''} ${o.d || (!a && !o.s) ? 'disabled' : ''} class="${o.bad ? 'crit' : ''}">${m ? `<span class="tick">${o.c ?? o.r ? ic('check', 13) : ''}</span>` : ''}${o.sw ? `<i class="swt" style="background:${o.sw}"></i>` : ''}${o.i ? ic(o.i, 14) : ''}<span class="grow">${l}${o.x ? `<span class="xs f3 blk">${o.x}</span>` : ''}</span>${o.n !== undefined ? `<span class="xs f3">${o.n}</span>` : ''}${o.k ? `<kbd>${o.k}</kbd>` : ''}${o.s ? ic('chevron-right', 13) : ''}</button>`
  return 'pin' in o ? `<div class="mpin">${h}<button class="ib sm" data-stay title="${o.pin ? '取消固定' : '固定到列表头'}" aria-label="${o.pin ? '取消固定' : '固定到列表头'}" aria-pressed="${o.pin}" data-a="pinbox:${l.trim()}">${ic(o.pin ? 'pin-off' : 'pin', 13)}</button></div>` : h
}
function place(m, r, side) {
  const w = m.offsetWidth, h = m.offsetHeight
  m.style.left = Math.max(8, side ? (r.right + w > innerWidth - 8 ? r.left - w + 4 : r.right - 4) : Math.min(r.left, innerWidth - w - 8)) + 'px'
  m.style.top = Math.max(8, Math.min(side ? r.top - 6 : r.bottom + 4, innerHeight - h - 8)) + 'px'
}
function menu(at, get) {
  CUR = [{ at, get }]
  $('#layer').innerHTML = '<div class="scrim" data-a="shut"></div>'
  drawMenu(0)
}
function drawMenu(n) {
  document.querySelectorAll('.menu').forEach((m) => +m.dataset.n >= n && m.remove())
  const { at, get } = CUR[n]
  $('#layer').insertAdjacentHTML('beforeend', `<div class="menu" role="menu" data-n="${n}">${get().map((x, i) => entry(x, i)).join('')}</div>`)
  const m = $(`.menu[data-n="${n}"]`)
  place(m, at instanceof Element ? at.getBoundingClientRect() : at, n > 0)
}
function shut() { CUR = []; $('#layer').innerHTML = ''; document.querySelectorAll('[data-m][aria-expanded=true]').forEach((b) => b.setAttribute('aria-expanded', 'false')) }
const named = (s) => { const [k, ...r] = s.split(':'); return () => (M[k] ? M[k](...r) : [['没有登记的菜单 ' + k, '']]) }

// 弹窗
function drawDlg() {
  const [k, ...r] = S.dlg.split(':'), d = D[k](...r)
  $('#dlg').innerHTML = `<div class="shade ${d.c || ''}" data-a="undlg"></div><div class="dlg ${d.c || ''}" role="dialog" aria-modal="true" aria-label="${esc(d.t)}" style="width:min(${d.w || 480}px,calc(100vw - 32px))"><div class="flex dh"><b class="grow">${d.t}</b>${d.h || ''}${ib('x', d.x || '关闭', d.xa || 'undlg')}</div><div class="db">${d.b}</div>${d.f ? `<div class="flex df">${d.f}</div>` : ''}</div>`
}
let tt
function toast(t, undo, acts) {
  $('.toast')?.remove(); clearTimeout(tt); A.undo.f = undo
  $('.canvas').insertAdjacentHTML('beforeend', `<div class="toast" role="status">${esc(t)}${undo ? '<button data-a="undo">撤销 ⌘Z</button>' : ''}${(acts || []).map((l) => `<button data-a="shut">${l}</button>`).join('')}</div>`)
  tt = setTimeout(() => $('.toast')?.remove(), 4500)
}

// 收起列表后，指着任意主菜单都能先看它的列表
let pt
function showPeek(d) {
  clearTimeout(pt)
  pt = setTimeout(() => { S.peek = d; const e = $('#peek'); e.innerHTML = P[d].list(); e.style.width = P[d].lw + 'px'; e.dataset.on = 1; e.setAttribute('aria-label', P[d].name + ' · 预览') }, S.peek ? 60 : 180)
}
function hidePeek() { clearTimeout(pt); S.peek = null; delete $('#peek').dataset.on }

const AIMSG = []
const aiPanel = () => `<div class="flex"><b class="grow">问 AI</b>${mib('history', '历史对话', 'aihist')}${ib('square-pen', '新对话 ⌥⌘N', 'ainew')}${mib('picture-in-picture-2', '切换显示模式', 'aimode')}${ib('external-link', '在 AI 对话里打开 ⇧⌥W', 'go:chats:a1')}${ib('x', '关闭 ⌘J', 'ai')}</div>
  ${V('aictx') ? lnk('带上正在看的内容', 'rad:aictx:') : `<div class="flex xs f3"><span class="grow cut">正在看：${esc(labelOf(S.d, S.id[S.d]))}</span>${ib('x', '移除上下文', 'rad:aictx:off')}</div>`}${P.today.waiting() ? li(`<span class="grow">${P.today.waiting()} 件事等你决定</span>${ic('chevron-right', 14)}`, 'go:today:need') : ''}
  <div class="grow aimsg">${AIMSG.map(([w, t]) => (w === ME ? `<div class="msg me"><div class="bub">${esc(t)}</div></div>` : `<p style="margin-top:12px">${esc(t)}</p>`)).join('') || `<div class="sug">${(P[S.d].ask || ['总结这一页', '接下来该做什么']).map((q) => `<button class="lnk s" data-a="${enc('aiask:' + q)}">${q}</button>`).join('')}</div>`}</div>${cmp('side', '问点什么', mib('plus', '添加附件或引用', 'plus') + sel('aimodel', ['自动选择', 'Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'], '自动选择', '模型'))}`
M.aihist = () => [...CHATS.slice(0, 5).map((c) => [c.name, 'go:chats:' + c.id]), '-', ['查看已归档', '', { s: CHATS.filter((c) => c.arc).map((c) => [c.name, 'go:chats:' + c.id]) }]]
M.aimode = () => rads('aim', [['', '侧边栏'], ['f', '悬浮窗']], '')
SEND.side = (t) => { AIMSG.push([ME, t], ['助手', '这是原型，不会真的回答。']); refresh() }

const T = (l) => ['toast:' + l]
const MAC = {
  MailAgent: () => [['关于 MailAgent', 'go:settings:general/about'], ['检查更新', 'go:settings:general/about'], '-', ['设置', 'go:settings', { k: '⌘,' }], ['账户', 'go:settings:accounts'], '-', tm('隐藏 MailAgent', { k: '⌘H' }), tm('隐藏其他', { k: '⌥⌘H' }), tm('全部显示'), '-', tm('退出 MailAgent', { k: '⌘Q' })],
  文件: () => [['写邮件', 'compose', { k: '⌘N' }], ['新对话', 'newchat', { k: '⌥⌘N' }], ['新建事项', 'dlg:newmatter'], ['新建日程', 'dlg:event:new'], ['快速添加', 'dlg:quick', { k: '⌃⌥⌘A' }], '-', ['新标签页', P[S.d].tabs ? P[S.d].newtab || 'palette' : '', { k: '⌘T' }], ['重新打开关闭的标签', S.closed[S.d]?.length ? 'reopen' : '', { k: '⇧⌘T' }], ['关闭标签页', P[S.d].tabs ? 'close:' + S.id[S.d] : '', { k: '⌘W' }]],
  编辑: () => [['撤销上一步', 'undo', { k: '⌘Z' }], '-', tm('剪切', { k: '⌘X' }), tm('复制', { k: '⌘C' }), tm('粘贴', { k: '⌘V' }), tm('全选', { k: '⌘A' }), '-', ['搜索', 'palette', { k: '⌘K' }]],
  显示: () => [['显示列表', 'fold', { c: !S.nolist, k: '[' }], ['显示主菜单', 'rail', { c: !S.norail }], ['显示 AI 侧栏', 'ai', { c: S.ai, k: '⌘J' }], '-', ['跟随系统', 'theme:', { r: !S.theme }], ['浅色', 'theme:light', { r: S.theme === 'light' }], ['深色', 'theme:dark', { r: S.theme === 'dark' }], '-', ['切换界面语言', 'toast:切换中文和英文', { k: '⌥G' }], tm('重新加载'), tm('进入全屏幕', { k: '⌃⌘F' })],
  前往: () => [['后退', S.hi > 0 ? 'back' : '', { k: '⌘[' }], ['前进', S.hi < S.hist.length - 1 ? 'fwd' : '', { k: '⌘]' }], '-', ...RAIL.map((d) => (d.length > 1 ? [P[d].name, 'go:' + d, d === 'chats' ? { k: '⌘O' } : d === 'groups' ? { k: '⌘G' } : {}] : '-')), '-', ['需要我', 'go:today:need', { k: '⌃⌥⌘M' }]],
  AI: () => [['问 AI', 'ai', { k: '⌘J' }], ['新对话', 'newchat', { k: '⌥⌘N' }], '-', ['等你决定的事', 'go:today:need'], ['Agent 运行记录', 'go:agents']],
  窗口: () => [tm('最小化', { k: '⌘M' }), tm('缩放'), '-', ['MailAgent', 'shut', { r: true }]],
  帮助: () => [['快捷键', 'dlg:keys', { k: '?' }], ['使用说明', 'toast:打开官网文档'], ['意见反馈', 'dlg:feedback'], ['导出诊断包', 'go:settings:general/about']]
}
M.tab = (t) => { const l = S.tabs[S.d], i = l.indexOf(t); return [['关闭', 'close:' + t, { k: '⌘W' }], [V(`keep.${S.d}.${t}`) ? '取消保留标签' : '保留标签', `tog:keep.${S.d}.${t}:`, { x: '保留后不会被下一个打开的对象替换' }], ['左移', i > 0 ? `tabmv:${t}:-1` : '', { k: '⇧←' }], ['右移', i < l.length - 1 ? `tabmv:${t}:1` : '', { k: '⇧→' }], ['关闭其他', l.length > 1 ? 'tabonly:' + t : ''], ['关闭右侧', i < l.length - 1 ? 'tabright:' + t : ''], '-', ['重新打开关闭的标签', S.closed[S.d]?.length ? 'reopen' : '', { k: '⇧⌘T' }]] }
D.keys = () => ({ t: '快捷键', w: 720, b: search('q-keys', '搜索快捷键') + `<div class="keys">${KEYS.map(([g, ks]) => { const f = ks.filter((k) => (k[0] + k[1]).toLowerCase().includes(Q('q-keys'))); return f.length ? `<div><h2>${g}</h2>${f.map(([a, b]) => `<div class="li s"><span class="grow">${a}</span><kbd class="f3">${b}</kbd></div>`).join('')}</div>` : '' }).join('')}</div>` })
Object.assign(A, {
  go: (d, ...r) => go(d, r.join(':')), tab: (d, ...r) => go(d, r.join(':'), { tab: 1 }), back: () => jump(S.hi - 1), fwd: () => jump(S.hi + 1), hist: (i) => jump(+i),
  fold: () => { S.nolist = !S.nolist; shut(); hidePeek(); refresh() }, rail: () => { S.norail = !S.norail; if (S.norail) S.nolist = true; shut(); refresh() },
  lay: (v) => { S.nolist = v !== 'a'; S.norail = v === 'c'; refresh() },
  theme: (v) => { S.theme = v; if (v) root.dataset.theme = v; else delete root.dataset.theme; shut(); refresh() },
  accent: (v) => { S.accent = v; refresh() },
  tog: (k, d) => { S.v[k] = !V(k, !!d); CUR.length ? (refresh(), drawAll()) : refresh() }, rad: (k, ...v) => { if (k.startsWith('tier.') && v[0] === '免审批' && !S.v['tieroked.' + k] && risky(k)) { S.pend = k; return A.dlg('tierask:' + k + '::' + k.split('.').slice(2).join('.')) } S.v[k] = v.join(':'); shut(); refresh(); if (k === 'cv') P.calendar.after() },
  close: (t) => { const l = S.tabs[S.d], i = l.indexOf(t); if (S.locked.has(t)) return (shut(), A.dlg('closetab:' + t)); l.splice(i, 1); (S.closed[S.d] ||= []).push(t); if (!l.length) l.push(P[S.d].items()[0].id); S.id[S.d] === t ? go(S.d, l[Math.min(i, l.length - 1)]) : (shut(), refresh()) },
  tabmv: (t, n) => { const l = S.tabs[S.d], i = l.indexOf(t); l.splice(i, 1); l.splice(i + +n, 0, t); shut(); refresh() },
  tabonly: (t) => { S.closed[S.d] = S.tabs[S.d].filter((x) => x !== t); S.tabs[S.d] = [t]; go(S.d, t) }, tabright: (t) => { const l = S.tabs[S.d], i = l.indexOf(t); (S.closed[S.d] ||= []).push(...l.splice(i + 1)); go(S.d, l.includes(S.id[S.d]) ? S.id[S.d] : t) },
  reopen: () => { const t = S.closed[S.d].pop(); shut(); go(S.d, t, { tab: 1 }) },
  ai: () => { S.ai = !S.ai; shut(); refresh(); if (S.ai) $('#cmp-side').focus() }, aiask: (...q) => SEND.side(q.join(':')), ainew: () => { AIMSG.length = 0; refresh() },
  shut, palette: () => palette(0, 1), toast: (...t) => { shut(); toast(t.join(':')) }, undo: () => { const f = A.undo.f; A.undo.f = null; $('.toast')?.remove(); f ? f() : toast('没有可以撤销的') },
  dlg: (...k) => { if (k[0] === 'newtab') return A.newtab(); shut(); S.dlg = k.join(':'); drawDlg(); $('#dlg .in, #dlg input')?.focus() }, undlg: () => { S.dlg = null; $('#dlg').innerHTML = '' }, done: (...t) => { A.undlg(); shut(); toast(t.join(':')) },
  send: (k) => { const e = $('#cmp-' + k), t = e.value.trim(); if (!t) return; e.value = ''; SEND[k] ? SEND[k](t) : toast('已发送（示例，没有真的发出）'); const n = $('#cmp-' + k); if (n) { n.value = ''; n.focus() } },
  notes: () => toggleNotes(), pkey: () => palette()
})
function drawAll() { const n = CUR.length; for (let i = 0; i < n; i++) { if (i) { const pm = $(`.menu[data-n="${i - 1}"]`); CUR[i].at = pm.querySelector(`[data-sub="${CUR[i].i}"]`) } drawMenu(i) } }
const run = (s) => { const [k, ...r] = s.split(':'); if (!k) return; A[k] ? A[k](...r) : toast('没有登记的动作 ' + k) }

document.addEventListener('click', (e) => {
  const m = e.target.closest('[data-m]'); if (m) return m.getAttribute('aria-expanded') === 'true' ? shut() : mac(m)
  const mn = e.target.closest('[data-menu]'); if (mn) return menu(mn, named(mn.dataset.menu))
  if (e.target.closest('[data-sub]')) return
  const b = e.target.closest('[data-a]'), r = e.target.closest('[data-row]')
  if (b && (!r || r.contains(b))) { if (!b.disabled) run(b.dataset.a); return }
  if (r) { const [d, ...id] = r.dataset.row.split(':'); if (P[d].pick?.(id.join(':'), e)) return; go(d, id.join(':'), { tab: e.metaKey || e.ctrlKey }) }
})
const mac = (b) => { shut(); menu(b, MAC[b.dataset.m]); b.setAttribute('aria-expanded', 'true') }
function botBtn() { const m = $('#main'), k = $('#main .dock'); if (!k) return; let b = $('.tobot', k); if (!b) { k.insertAdjacentHTML('afterbegin', ib('chevron-down', '滚动到底部', 'bottom', 'class="ib tobot"').replace('class="ib" ', '')); b = $('.tobot', k) } if (b) b.hidden = m.scrollHeight - m.scrollTop - m.clientHeight < 120 }
A.bottom = () => { $('#main').scrollTop = 1e6 }
document.addEventListener('scroll', (e) => { if (e.target.id === 'main') botBtn() }, true)
document.addEventListener('contextmenu', (e) => {
  const h = e.target.closest('[data-a=back],[data-a=fwd]')
  if (h) { e.preventDefault(); return menu(h, () => S.hist.map((x, i) => [P[x.d].name + (P[x.d].items ? '　' + labelOf(x.d, x.id) : ''), 'hist:' + i, { r: i === S.hi }]).reverse().slice(0, 12)) }
  const c = e.target.closest('[data-ctx]'); if (c) { e.preventDefault(); menu({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }, named(c.dataset.ctx)) }
})
document.addEventListener('mouseover', (e) => {
  const m = e.target.closest('[data-m]'); if (m && $('.menubar [aria-expanded=true]') && m.getAttribute('aria-expanded') !== 'true') mac(m)
  const it = e.target.closest('.menu button')
  if (it) { const n = +it.closest('.menu').dataset.n; if (it.dataset.sub !== undefined) { if (CUR[n + 1]?.i !== it.dataset.sub || !$(`.menu[data-n="${n + 1}"]`)) { CUR = CUR.slice(0, n + 1); const g = CUR[n].get; CUR.push({ at: it, i: it.dataset.sub, get: () => g()[+it.dataset.sub][2].s }); drawMenu(n + 1) } } else if (CUR.length > n + 1) { CUR = CUR.slice(0, n + 1); document.querySelectorAll('.menu').forEach((x) => +x.dataset.n > n && x.remove()) } }
  if (!S.nolist) return
  const r = e.target.closest('[data-rail]')
  if (r) showPeek(r.dataset.rail); else if (e.target.closest('#peek')) clearTimeout(pt); else if (S.peek && !e.target.closest('.menu,.scrim')) { clearTimeout(pt); pt = setTimeout(hidePeek, 180) } else if (!S.peek) clearTimeout(pt)
})
document.addEventListener('input', (e) => { if (e.target.dataset.live === undefined || e.isComposing) return; S.v['q.' + e.target.id] = e.target.value; if (S.peek && e.target.closest('#peek')) { $('#peek').innerHTML = P[S.peek].list(); const x = $('#peek #' + e.target.id); x.focus(); x.setSelectionRange(9e3, 9e3) } else { const id = e.target.id; refresh(); const x = document.getElementById(id); x.focus(); x.setSelectionRange(9e3, 9e3) } })
document.addEventListener('compositionend', (e) => { const t = e.target; setTimeout(() => t.dispatchEvent(new Event('input', { bubbles: true }))) })
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return
  const c = e.metaKey || e.ctrlKey, typing = /INPUT|TEXTAREA/.test(e.target.tagName)
  if (e.key === 'Escape') { if ($('#layer').innerHTML) return shut(); if (S.dlg) return A.undlg(); if ($('.notes')) return toggleNotes(); if (S.peek) return hidePeek(); if (P[S.d].esc?.()) return }
  const g = c && { '[': 'back', ']': 'fwd', k: 'pkey', j: 'ai', t: P[S.d].tabs ? 'newtab' : '', w: P[S.d].tabs ? 'close:' + S.id[S.d] : '', ',': 'go:settings' }[e.key]
  if (g) { e.preventDefault(); return run(g) }
  if (c && e.key === 'z' && !typing) return A.undo()
  if (e.key === 'Enter' && !e.shiftKey && e.target.id?.startsWith('cmp-')) { e.preventDefault(); return A.send(e.target.id.slice(4)) }
  if (e.target.matches('[data-row],.li.go') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return e.target.click() }
  if ($('.menu') && /Arrow(Up|Down)/.test(e.key)) { e.preventDefault(); const l = [...document.querySelectorAll('.menu button:not(:disabled)')], i = l.indexOf(document.activeElement); return l[(i + (e.key === 'ArrowDown' ? 1 : l.length - 1) + (i < 0 && e.key === 'ArrowUp' ? 1 : 0)) % l.length].focus() }
  if (typing || c || S.dlg || $('#layer').innerHTML) return
  if (e.key === '[') return A.fold()
  if (e.key === '?') return A.dlg('keys')
  P[S.d].keys?.(e)
})

// 功能对照
function toggleNotes() {
  if ($('.notes')) return $('.notes').remove()
  document.body.insertAdjacentHTML('beforeend', `<div class="notes" role="dialog" aria-label="功能对照"><div class="flex"><b class="grow">${P[S.d].name}：功能对照</b>${ib('x', '关闭', 'notes')}</div>${notesFor(S.d)}</div>`)
}

$('#menubar').innerHTML = `<span style="padding:0 8px 0 4px;display:grid">${ic('apple', 15)}</span>${Object.keys(MAC).map((k, i) => `<button class="${i ? '' : 'app'}" data-m="${k}" aria-haspopup="menu" aria-expanded="false">${k}</button>`).join('')}<span class="right"><button class="flex" style="gap:5px" title="MailAgent 菜单栏图标" data-menu="tray">${ic('mail', 14)}3</button>${ic('wifi', 15)}${ic('battery-medium', 17)}<span>12月21日 周一 15:54</span></span>`
M.tray = () => [['3 件事等你决定', 'go:today:need'], ['2 封未读邮件', 'go:mail'], ['下一场：发布同步 16:30', 'go:calendar'], '-', ['快速添加', 'dlg:quick', { k: '⌃⌥⌘A' }], ['问 AI', 'ai'], '-', ['打开 MailAgent', 'shut'], ['设置', 'go:settings'], tm('退出')]
S.theme = root.dataset.theme || ''
for (const d in P) if (P[d].items && !S.id[d]) S.id[d] = P[d].first || P[d].items()[0].id
for (const d in P) if (P[d].tabs) S.tabs[d] = [...P[d].tabs]
go('mail')
