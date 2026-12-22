// 共用的小零件和状态。页面只拼 HTML，点击统一由 app.js 按 data-a 分发。
const ic = (n, s = 16) => `<svg data-i="${n}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${s < 15 ? 2 : 1.75}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const ME = '我'
const hue = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)
// Agent 头像：形状、颜色、表情取自 mockups/assistant（bloub，默认扁平）。真人仍是首字圆标。
const LOOKS = {
  '通用 Agent': ['circle', '#5583d0'], 助手: ['circle', '#5583d0'], 周报助手: ['squircle', '#6da05b'], 跟进助手: ['ghost', '#8a6cc8'], 事项跟进: ['pebble', '#e36f3d'], 通讯录治理: ['octopus', '#d876a8'],
  联系人画像: ['cloud', '#4a9d97'], 邮件预处理: ['capsule', '#9a6a4f'], 日报: ['hexagon', '#e5b63c'], 月报: ['pentagon', '#d4574e'], 项目进度同步: ['diamond', '#98958c'], 邮件搜索助手: ['droplet', '#5583d0'], 新: ['circle', '#98958c']
}
const lookOf = (n) => S.v['look.' + n] || { style: 'flat', shape: LOOKS[n][0], color: LOOKS[n][1], expression: 'neutral' }
// 状态：resting 待命、checking 查看中、running 执行中、drafting 写稿中、waiting 等我、done 完成、stuck 卡住、error 出错
const bav = (n, size, state = 'resting', live = false, follow = false) => `<span class="avb" title="${esc(n)}">${bot({ look: lookOf(n), size, state, ...(live ? { live, follow } : {}) })}</span>`
const av = (n, c = '', state, live) => LOOKS[n] ? bav(n, /lg/.test(c) ? 48 : /xs/.test(c) ? 18 : 24, state, live) : `<span class="av ${c}" style="--h:${hue(n)}">${n === ME ? '我' : /^[A-Z]/.test(n) ? n.split(' ').map((w) => w[0]).join('').slice(0, 2) : n.slice(0, 1)}</span>`
const by = (arr, id) => arr.find((x) => x.id === id) || arr[0]

const S = {
  d: 'mail', id: {}, tabs: {}, closed: {}, locked: new Set(), v: {}, open: null, peek: null,
  nolist: false, norail: false, ai: false, accent: '陶土', theme: '', hist: [], hi: -1, dlg: null
}
// 取一个界面状态；没设过就用默认值
const V = (k, d) => S.v[k] ?? d
const enc = (a) => esc(a)

// 按钮类
const ib = (icon, label, a, x = '') => `<button class="ib" title="${esc(label)}" aria-label="${esc(label)}" data-a="${enc(a)}" ${x}>${ic(icon)}</button>`
const btn = (label, a, k = '', icon) => `<button class="btn ${k}" data-a="${enc(a)}">${icon ? ic(icon, 14) : ''}${label}</button>`
const lnk = (label, a) => `<button class="lnk" data-a="${enc(a)}">${label}</button>`
const mb = (label, menu, k = 'btn') => `<button class="${k} hasmenu" aria-haspopup="menu" data-menu="${enc(menu)}">${label}${ic('chevron-down', 13)}</button>`
const mib = (icon, label, menu, x = '') => `<button class="ib" title="${esc(label)}" aria-label="${esc(label)}" aria-haspopup="menu" data-menu="${enc(menu)}" ${x}>${ic(icon)}</button>`
const seg = (k, opts, d, a) => `<span class="seg" role="group">${opts.map((o) => { const [v, l, t] = Array.isArray(o) ? o : [o, o]; return `<button data-a="${enc(a ? `${a}:${v}` : `rad:${k}:${v}`)}" aria-pressed="${(k ? V(k, d) : d) === v}" ${t ? `title="${esc(t)}" aria-label="${esc(t)}"` : ''}>${l}</button>` }).join('')}</span>`
const txts = (k, opts, d) => opts.map(([v, l, n]) => `<button class="txt" data-a="${enc(`rad:${k}:${v}`)}" aria-pressed="${V(k, d) === v}">${l}${n ? `<span class="n">${n}</span>` : ''}</button>`).join('')
const utabs = (k, opts, d) => `<div class="utabs" role="tablist">${opts.map(([v, l, n]) => `<button role="tab" data-a="${enc(`rad:${k}:${v}`)}" aria-pressed="${V(k, d) === v}">${l}${n ? `<span class="n">${n}</span>` : ''}</button>`).join('')}</div>`
const sw = (k, label, d) => `<button class="sw" role="switch" aria-checked="${!!V(k, d)}" aria-label="${esc(label)}" data-a="${enc(`tog:${k}:${d ? 1 : ''}`)}"></button>`
const ck = (k, label, d) => `<button class="ck" role="checkbox" aria-checked="${!!V(k, d)}" aria-label="${esc(label)}" data-a="${enc(`tog:${k}:${d ? 1 : ''}`)}">${ic('check', 12)}</button>`
const ckl = (k, label, d, h) => `<label class="ckl">${ck(k, label, d)}<span>${label}${h ? `<span class="xs f3 blk">${h}</span>` : ''}</span></label>`
// 下拉：选项在 PICK 里登记，菜单自动生成
const PICK = {}
const sel = (k, opts, d, label = '') => { PICK[k] = [opts, d]; const o = opts.map((x) => (Array.isArray(x) ? x : [x, x])); return `<button class="sel" aria-haspopup="menu" aria-label="${esc(label)}" data-menu="${enc(`pick:${k}`)}">${(o.find((x) => x[0] === V(k, d)) || o[0])[1]}${ic('chevron-down', 13)}</button>` }
// 输入
const inp = (id, ph = '', v = '', x = '') => `<input class="in" id="${id}" placeholder="${esc(ph)}" aria-label="${esc(ph || id)}" value="${esc(v)}" ${x}>`
const ta = (id, ph = '', v = '', rows = 3) => `<textarea class="in" id="${id}" rows="${rows}" placeholder="${esc(ph)}" aria-label="${esc(ph || id)}">${esc(v)}</textarea>`
const fld = (label, c, h = '') => `<div class="fl"><span class="s f2">${label}</span><div>${c}${h ? `<p class="xs f3" style="margin-top:4px">${h}</p>` : ''}</div></div>`
const search = (id, ph, x = '') => `<label class="field grow">${ic('search', 14)}<input id="${id}" data-live placeholder="${esc(ph)}" value="${esc(V('q.' + id, ''))}" aria-label="${esc(ph)}">${x}</label>`
const Q = (id) => V('q.' + id, '').toLowerCase()
// 折叠
const disc = (k, label, html, d) => `<button class="disc" aria-expanded="${!!V(k, d)}" data-a="${enc(`tog:${k}:${d ? 1 : ''}`)}">${ic(V(k, d) ? 'chevron-down' : 'chevron-right', 14)}<span class="grow">${label}</span></button>${V(k, d) ? html : ''}`
// 列表头：标题一行，下面可以再放一行
const lh = (title, acts, second = '') => `<div class="lhead"><b class="lt cut">${title}</b><span class="grow"></span>${acts}</div>${second ? `<div class="lhead lh2">${second}</div>` : ''}`
// 列表行；menu 是右键菜单的名字
const row = (d, id, inner, c = '', menu = '') => `<div class="row ${c}" role="button" tabindex="0" data-row="${enc(`${d}:${id}`)}" ${menu ? `data-ctx="${enc(`${menu}:${id}`)}"` : ''} ${S.id[d] === id && S.d === d ? 'aria-current="true"' : ''}>${inner}</div>`
const li = (inner, a = '', menu = '') => a ? `<div class="li go" role="button" tabindex="0" data-a="${enc(a)}" ${menu ? `data-ctx="${enc(menu)}"` : ''}>${inner}</div>` : `<div class="li" ${menu ? `data-ctx="${enc(menu)}"` : ''}>${inner}</div>`
const sec = (h, html, acts = '') => `<section class="sec">${h || acts ? `<div class="flex sech"><h2 class="grow">${h}</h2>${acts}</div>` : ''}${html}</section>`
const kv = (k, v) => `<div class="kv"><span class="f3">${k}</span><span>${v}</span></div>`
const note = (icon, html, acts = '', k = '') => `<div class="box flex note ${k}">${ic(icon, 15)}<span class="grow s">${html}</span>${acts}</div>`
const empty = (t, h = '', acts = '') => `<div class="empty"><p class="b">${t}</p>${h ? `<p class="s f3">${h}</p>` : ''}${acts ? `<div class="flex" style="justify-content:center;margin-top:12px">${acts}</div>` : ''}</div>`
const cmp = (key, ph, left = '', right = '', top = '') => `<div class="cmp">${top}<textarea id="cmp-${key}" rows="1" placeholder="${esc(ph)}" aria-label="${esc(ph)}"></textarea><div class="cbar">${left}<span class="grow"></span>${right}<button class="ib go" title="发送 ↩" aria-label="发送" data-a="send:${key}">${ic('arrow-up')}</button></div></div>`

const P = {} // 主菜单页
const M = {} // 菜单：名字 → (参数) => 条目
const D = {} // 弹窗：名字 → (参数) => { t, b, f, w }
const A = {} // 动作
const SEND = {} // 输入框发送
// 条目写法：'-' 分隔线；'#标题' 小标题；[文字, 动作, 选项]
// 选项：k 快捷键，c 勾选（多选，菜单不关），r 单选，n 计数，x 说明，i 图标，s 子菜单，d 不可用，bad 危险
const tm = (l, o) => [l, 'toast:已执行「' + l + '」', o] // 点了就生效、没有后续界面的动作
const rads = (k, opts, d) => opts.map((o) => { const [v, l, x] = Array.isArray(o) ? o : [o, o]; return [l, `rad:${k}:${v}`, { r: V(k, d) === v, x }] })
const togs = (k, opts) => opts.map(([v, l, n, d]) => [l, `tog:${k}.${v}:${d ? 1 : ''}`, { c: !!V(`${k}.${v}`, d), n }])
M.pick = (k) => rads(k, ...PICK[k])
// 聊天气泡；acts(i) 是悬停时出现的操作
const bubbles = (msgs, acts) => msgs.map(([w, t, x, ex], i) => w === ME
  ? `<div class="msg me">${acts ? `<div class="mact">${acts(i)}</div>` : ''}<div class="bub">${esc(x)}${ex || ''}</div></div>`
  : `<div class="msg">${msgs[i - 1]?.[0] === w ? '<span style="width:28px"></span>' : av(w)}<div class="grow">${msgs[i - 1]?.[0] === w ? '' : `<div class="xs f3"><span class="b f2">${w}</span>　${t}</div>`}<div style="margin-top:2px">${esc(x)}${ex || ''}</div></div>${acts ? `<div class="mact">${acts(i)}</div>` : ''}</div>`).join('')
