// 「手机」设置页小样：接在设置拆页的原型上，加一个大类和添加、允许、断开三段流程。
// 示例数据都是编造的。右下角的手机只为演示两边怎么配合，不属于桌面应用。

const PHONES = {
  none: [],
  one: [{ id: 'a', name: '我的 iPhone', model: 'iPhone 15 Pro', st: '在线，直接连接', on: 1 }],
  two: [
    { id: 'a', name: '我的 iPhone', model: 'iPhone 15 Pro', st: '在线，经中继连接', on: 1 },
    { id: 'b', name: '放在公司抽屉里专门用来测试新版本的那台旧手机', model: 'iPhone 13 mini', st: '上次在线：12 月 9 日' }
  ],
  relay: [{ id: 'a', name: '我的 iPhone', model: 'iPhone 15 Pro', st: '上次在线：今天 15:40' }]
}
let phones = [], look = 'none', step = 'qr', left = 120, tick, wait
const DIGITS = '48 21 60'
const phoneOf = (id) => phones.find((p) => p.id === id)

// 页面
const phoneRow = (p) => {
  const name = V('ren') === p.id
    ? `<input class="in ren" id="ren" aria-label="手机的名字" maxlength="40" value="${esc(p.name)}">`
    : `<span class="blk cut" title="${esc(p.name)}">${esc(p.name)}</span>`
  return `<div class="li ph-row">${ic('smartphone', 20)}<span class="grow">${name}<span class="blk xs f3">${p.model} · ${p.on ? '<i class="on"></i>' : ''}${p.st}</span></span>${btn('改名', 'phren:' + p.id, 'sm quiet')}${btn('断开', 'phask:' + p.id, 'sm')}</div>`
}
const phoneRest = () => G('', R('接着电源时，不让这台 Mac 休眠', 'Mac 休眠后手机连不上。屏幕照常会关；合上盖子通常还是会休眠。', sw('phw', '接着电源时，不让这台 Mac 休眠', 1)))
  + disc('phadv', '高级', R('中继服务器', '手机没法直接连到这台 Mac 时，加密后的内容经它转发，它看不到内容。换了以后，手机要重新扫码。', sel('phr', ['默认', '自己架设'], '默认', '中继服务器'))
    + (V('phr') === '自己架设' ? env('phu', '服务器地址', '', '', { rs: 0, ph: 'https://' }) + R('连接情况', '', btn('测试连接', 'toast:小样里不会真的去连', 'sm')) : ''))

const phonePage = () => {
  if (look === 'load') return `<section class="sec" aria-busy="true"><div class="li ph-row"><i class="sk" style="width:20px;height:28px"></i><span class="grow"><i class="sk" style="width:120px"></i><i class="sk" style="width:200px;margin-top:8px"></i></span></div></section>`
  if (look === 'fail') return empty('没读到手机列表', '后台服务没有回应，手机这时也连不上。', btn('重新加载', 'phlook:two'))
  if (look === 'intel') return empty('这台 Mac 不能和手机直连', '直连需要 Apple 芯片，这台 Mac 是 Intel 芯片。可以改用手机浏览器访问，要先自己配置 Cloudflare。', btn('打开「远程访问」', 'go:settings:realtime/remote'))
  const warn = look === 'relay' ? note('wifi-off', '连不上中继服务器<span class="blk xs f3">手机可能连不上这台 Mac。先检查这台 Mac 的网络，再重试。</span>', btn('重试', 'phlook:two', 'sm'), 'ph-warn') : ''
  if (!phones.length) return empty('还没有连上手机', '先在 iPhone 上装好 MailAgent，再回到这里扫码。', btn('添加手机', 'phadd', 'pri'))
  return warn + G('已连上的手机', phones.map(phoneRow).join(''), '', btn('添加手机', 'phadd', 'sm', 'plus')) + phoneRest()
}

{
  const all = Object.entries(SET)
  all.forEach(([k]) => delete SET[k])
  for (const [k, s] of all) {
    SET[k] = s
    if (k === 'accounts') SET.phone = { name: '手机', icon: 'smartphone', subs: [['phone', '手机', phonePage]] }
  }
  INTRO['phone/phone'] = ['smartphone', 'app-window <> *smartphone', '在 iPhone 上看邮件、日程和 Teams，也能回信、让助手接着干活。手机直接连这台 Mac，内容全程加密。', '手机 iphone ios app 扫码 二维码 配对 中继 出门 休眠 断开']
  INTRO['realtime/remote'][2] = '在别的电脑或安卓手机上，用浏览器打开这台 Mac 上的 MailAgent。iPhone 请用「手机」一页连接。'
  const title = P.settings.title
  P.settings.title = () => (S.id.settings === 'phone/phone' ? '<span class="f3">手机</span>' : title())
}

// 弹窗：扫码、核对数字、连上
const clock = () => `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 后失效，只能用一次`
const qr = (off) => `<div class="qr ${off ? 'off' : ''}"><svg viewBox="-3 -3 ${QR[0] + 6} ${QR[0] + 6}" shape-rendering="crispEdges" role="img" aria-label="配对二维码"><path d="${QR[1]}"/></svg>${off ? btn('换一个新的', 'phnew', 'pri') : ''}</div>`
const STEPS = {
  qr: () => ({
    t: '添加手机',
    b: `<div class="ph-add">${qr()}<div><ol><li>在 iPhone 上打开 MailAgent</li><li>点「扫 Mac 上的二维码」，对准左边</li><li>两边数字一样，就在这里点「允许」</li></ol><p class="xs f3" id="phleft">${clock()}</p></div></div>`,
    f: `<span class="s f3 grow">扫不了码？</span>${btn('复制配对链接', 'phcopy', '', 'copy')}`
  }),
  old: () => ({
    t: '添加手机',
    b: `<div class="ph-add">${qr(1)}<div><p class="b">二维码失效了</p><p class="s f2">为了安全，每个二维码只能用 2 分钟。换一个新的再扫。</p></div></div>`
  }),
  ask: () => ({
    t: '允许这台手机连接？',
    b: `<div class="ph-ask"><p class="s f2">「iPhone 15 Pro」想连接这台 Mac。先看手机上是不是同一组数字：</p><p class="digits" aria-label="${DIGITS.replace(/ /g, '').split('').join(' ')}">${DIGITS}</p><p class="s f2">允许后，这台手机能看你的邮件、日程和 Teams，也能用你的账号回复。数字不一样，就不要允许。</p></div>`,
    f: btn('不允许', 'phno', '') + btn('数字一样，允许', 'phyes', 'pri')
  }),
  gone: () => ({
    t: '添加手机',
    b: `<div class="ph-add">${qr(1)}<div><p class="b">手机那边取消了</p><p class="s f2">还要连接的话，换一个新的二维码再扫。</p></div></div>`
  }),
  done: () => ({
    t: '手机连上了',
    b: `<div class="ph-ask"><p class="s f2">以后打开手机上的 MailAgent 就会自动连上，不用再扫码。</p><label class="ph-name"><span class="s f2">给这台手机起个名字</span><input class="in" id="phname" maxlength="40" value="iPhone 15 Pro"></label></div>`,
    f: btn('完成', 'phend', 'pri')
  })
}
D.phadd = () => ({ w: 560, c: 'phd', ...STEPS[step](), x: step === 'qr' || step === 'ask' ? '取消' : '关闭', xa: step === 'done' ? 'phend' : 'undlg' })
D.phoff = (id) => ({
  t: `断开「${esc(phoneOf(id).name)}」？`, w: 440,
  b: '<p class="s f2">这台手机马上就连不上了。它下次联网时，会删掉手机里存的邮件和聊天。要再用，得重新扫码。</p>',
  f: btn('取消', 'undlg') + btn('断开', 'phoff:' + id, 'bad')
})

// 演示用的手机
const face = '<span class="face"><i></i><i></i></span>'
const SCREEN = {
  first: () => `${face}<b>先连上你的 Mac</b><p>手机连上它，就能看、能回，也能让助手接着干活。</p><span class="grow"></span><button class="go" data-a="phscan">扫 Mac 上的二维码</button><button class="alt" data-a="phscan">粘贴配对链接</button>`,
  dial: () => '<span class="grow"></span><span class="spin"></span><p class="mid1">正在连接 Mac</p><span class="grow"></span>',
  ask: () => `<button class="cancel" data-a="phgone">取消</button><span class="grow"></span>${ic('monitor', 40)}<b>在 Mac 上点「允许」</b><p>两边数字一样再允许。</p><span class="digits">${DIGITS}</span><span class="grow"></span>`,
  done: () => `<b class="big">邮件</b>${[['Dev Rao', 'Re: 供应商合同修改意见'], ['Ada Lin', 'Q1 发布清单，周四前请确认'], ['Ben Ortiz', '演示间预算，第二版'], ['Grace Osei', '客户访谈时间']].map(([a, b]) => `<span class="m"><strong>${a}</strong>${b}</span>`).join('')}`
}
let screen = ''
const drawPhone = () => {
  const box = $('#phone'), open = S.dlg === 'phadd', now = !open ? '' : wait ? 'dial' : step === 'ask' || step === 'done' ? step : 'first'
  box.hidden = !open
  if (now === screen) return
  screen = now
  box.innerHTML = now ? `<p class="cap1">演示：点这台手机</p><div class="shell"><div class="scr at-${now}">${SCREEN[now]()}</div></div>` : ''
}

const toStep = (s) => {
  step = s
  clearTimeout(wait); wait = 0
  clearInterval(tick)
  if (s === 'qr') {
    left = 120
    tick = setInterval(() => { left -= 1; if (left <= 0) return toStep('old'); const e = $('#phleft'); if (e) e.textContent = clock() }, 1000)
  }
  A.dlg('phadd')
  const to = { qr: '[data-a=phcopy]', old: '[data-a=phnew]', gone: '[data-a=phnew]', ask: '[data-a=phno]', done: '#phname' }[s]
  $('#dlg ' + to)?.focus()
  if (s === 'done') $('#phname').select()
  drawPhone(); phStrip()
}
const undlg = A.undlg
Object.assign(A, {
  undlg: () => { const mine = S.dlg === 'phadd'; undlg(); if (!mine) return; clearInterval(tick); clearTimeout(wait); wait = 0; drawPhone(); phStrip(); $('#main [data-a=phadd]')?.focus() },
  phadd: () => toStep('qr'), phnew: () => toStep('qr'), phold: () => toStep('old'), phgone: () => toStep('gone'),
  phcopy: () => toast('已复制配对链接，发到手机上粘贴'),
  phscan: () => { if (step !== 'qr') return toast('二维码已经失效，先换一个新的'); wait = setTimeout(() => toStep('ask'), 700); drawPhone() },
  phno: () => { A.undlg(); toast('没有允许这台手机连接') },
  phyes: () => { phones = [...phones, { id: 'n' + Date.now(), name: 'iPhone 15 Pro', model: 'iPhone 15 Pro', st: '在线，直接连接', on: 1 }]; look = 'mine'; refresh(); toStep('done') },
  phend: () => { const v = $('#phname')?.value.trim(); if (v) phones.at(-1).name = v; A.undlg(); refresh() },
  phask: (id) => { A.dlg('phoff:' + id); $('#dlg .df [data-a=undlg]').focus() },
  phoff: (id) => { const n = phoneOf(id).name; phones = phones.filter((p) => p.id !== id); look = 'mine'; A.undlg(); refresh(); toast(`已断开「${n}」`) },
  phren: (id) => { S.v.ren = id; refresh(); $('#ren').focus(); $('#ren').select() },
  phlook: (k) => { shut(); if (S.dlg) A.undlg(); look = k; S.v.ren = ''; phones = structuredClone(PHONES[k] || []); refresh() }
})

// 改名：回车或点别处保存，Esc 还原
const saveName = (keep) => {
  const e = $('#ren'), id = V('ren')
  if (!e || !id) return
  S.v.ren = ''
  if (keep && e.value.trim()) phoneOf(id).name = e.value.trim()
  refresh()
  $(`#main [data-a="phren:${id}"]`)?.focus()
}
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return
  if (e.target.id === 'ren' && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); e.stopPropagation(); saveName(e.key === 'Enter') }
  if (e.target.id === 'phname' && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); A.phend() }
}, true)
document.addEventListener('focusout', (e) => { if (e.target.id === 'ren') setTimeout(() => saveName(1)) })

// 演示控制条
const LOOK = [['none', '还没有手机'], ['one', '一台手机'], ['two', '两台手机'], ['relay', '连不上中继'], ['load', '正在读取'], ['fail', '读取失败'], ['intel', 'Intel Mac']]
M.phlook = () => LOOK.map(([k, l]) => [l, 'phlook:' + k, { r: look === k }])
const phStrip = () => {
  const adding = S.dlg === 'phadd'
  $('#strip').innerHTML = `<span class="f2">演示控制</span>${seg('', [['light', '浅色'], ['dark', '深色']], isDark() ? 'dark' : 'light', 'theme')}${mb('页面状态：' + (LOOK.find(([k]) => k === look)?.[1] || '操作后的结果'), 'phlook')}${adding && step === 'qr' ? btn('让二维码过期', 'phold') + btn('让手机扫码', 'phscan') : ''}${adding && step === 'ask' ? btn('让手机取消', 'phgone') : ''}<span class="f2">示例数据都是编造的，二维码不能用来配对</span>`
}
const baseRender = render
render = (...a) => { baseRender(...a); phStrip(); drawPhone() }
go('settings', decodeURIComponent(location.hash.slice(1)) || 'phone')
