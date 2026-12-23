// 首次打开：连接 Mac、开通知、开面容解锁。系统权限弹窗只在点了对应按钮之后出现
let step = 0
const SETUP = [
  () => ({
    top: `${bot(96)}<h1>先连上你的 Mac</h1><p>邮件、Teams 和助手都在 Mac 上运行，手机用来看和处理。MailAgent 不会把邮件另存到别的服务器。</p>
      <ol><li>在 Mac 上打开 MailAgent</li><li>进「设置」里的「手机」</li><li>用手机扫屏幕上的二维码</li></ol>`,
    go: ['扫二维码', 'camera'],
    alt: ['粘贴配对链接', 'paste']
  }),
  () => ({
    cam: 1,
    top: `<div class="cam"><i></i>${ic('qr-code', 120, 1.1)}</div><h1 style="font-size:24px">对准 Mac 上的二维码</h1><p>二维码 2 分钟内有效，只能用一次。</p>`,
    go: ['扫到了', 'scanned'],
    alt: ['返回', 'first']
  }),
  () => ({
    top: `<span class="big">${ic('monitor', 54, 1.5)}</span><h1>在 Mac 上点「允许」</h1><p>Mac 会显示这台手机的名字和下面这组数字。两边一样再允许。</p><div class="code">48 21 60</div>`,
    go: ['Mac 上已经允许', 'paired'],
    alt: ['数字不一样', 'first']
  }),
  () => ({
    top: `<span class="big ok">${ic('circle-check', 54, 1.6)}</span><h1>连上了</h1><p>要处理的邮件、Teams 里等你回的、等你批准的事，到了就告诉你。夜里的合成一条，早上再推。</p>
      <div class="nt demo"><span class="ico">${bot(28)}</span><span class="grow"><b style="display:block">Dev Rao</b>付款周期对方想维持 30 天。回复已经写好。</span></div>`,
    go: ['打开通知', 'notify'],
    alt: ['先不开', 'face']
  }),
  () => ({
    top: `<span class="big">${ic('scan-face', 54, 1.5)}</span><h1>用面容锁住 App</h1><p>打开 App 和批准发送之前，先看一眼手机。手机借给别人时，邮件不会被看到。</p>`,
    go: ['打开面容解锁', 'faceOn'],
    alt: ['先不开', 'done']
  })
]
function renderSetup() {
  const p = SETUP[step]()
  const el = $('#setup')
  el.classList.toggle('dark', !!p.cam)
  el.innerHTML = `<div class="stop fade">${p.top}</div><div class="sbot"><button class="btn pri" data-a="su" data-v="${p.go[1]}">${p.go[0]}</button><button class="btn" data-a="su" data-v="${p.alt[1]}">${p.alt[0]}</button></div>`
}
const goStep = (n) => ((step = n), renderSetup())
function openSetup() {
  popAll()
  $('#setup').hidden = false
  $('#setup').style.transform = ''
  goStep(0)
}
function closeSetup() {
  spring({
    from: 0,
    to: H(),
    ...PANEL,
    on: (y) => ($('#setup').style.transform = `translateY(${-y}px)`),
    done: () => ($('#setup').hidden = true)
  })
}
/** 系统权限弹窗的样子。文字是 App 自己写的那句用途说明 */
function sysAsk(t, why, no, yes, then) {
  const d = document.createElement('div')
  d.className = 'osa'
  d.innerHTML = `<div role="alertdialog"><b>${t}</b><p>${why}</p><div><button>${no}</button><button>${yes}</button></div></div>`
  $('#setup').append(d)
  $$('button', d).forEach((b, i) => (b.onclick = () => (d.remove(), then(!!i))))
}
ACT.su = (k) => {
  if (k === 'first') return goStep(0)
  if (k === 'camera')
    return sysAsk(
      '「MailAgent」想访问相机',
      '用来扫描 Mac 上的配对二维码。',
      '不允许',
      '允许',
      (y) =>
        y
          ? goStep(1)
          : toast('没有相机也能连，在 Mac 上复制配对链接，到这里粘贴', { icon: 'camera' })
    )
  if (k === 'paste') return goStep(2)
  if (k === 'scanned')
    return sysAsk(
      '「MailAgent」想查找并连接本地网络上的设备',
      '在同一个 Wi-Fi 下直接连你的 Mac，速度更快。不允许也能连。',
      '不允许',
      '允许',
      () => goStep(2)
    )
  if (k === 'paired') return goStep(3)
  if (k === 'notify')
    return sysAsk(
      '「MailAgent」想给你发送通知',
      '通知可能包括提醒、声音和图标标记。',
      '不允许',
      '允许',
      () => goStep(4)
    )
  if (k === 'face') return goStep(4)
  if (k === 'faceOn')
    return sysAsk(
      '要允许「MailAgent」使用面容 ID 吗？',
      '用来解锁 App 和确认批准发送。',
      '不允许',
      '好',
      (y) => {
        S.push.face = y
        ACT.su('done')
      }
    )
  setTab('today')
  closeSetup()
}
ACT.unpair = () =>
  sheet({
    head: '<h3>断开这台 Mac？</h3>',
    body: `<p class="f2" style="padding:6px 0 4px">手机上缓存的邮件和 Teams 消息会删掉，Mac 上的不受影响。手机丢了的话，在 Mac 的「设置」里的「手机」也能断开。</p>`,
    foot: `<div class="flex"><button class="btn" data-a="sheetClose">取消</button><button class="btn fg" style="color:var(--crit)" data-a="unpairGo">断开</button></div>`
  })
ACT.unpairGo = () => (topSheet().close(), openSetup())
