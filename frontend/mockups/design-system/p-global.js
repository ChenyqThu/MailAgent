// 全局：通知中心、搜索面板、反馈、横幅
const NT = [
  { id: 'n1', g: '今天', k: '待办', t: '合同续签今天到期', x: '事项 · 等付款周期的答复', time: '9:00', to: 'go:matters:t3', un: 1, i: 'target' },
  { id: 'n2', g: '今天', k: '审阅', t: 'Q1 发布有一份提案待审阅', x: '跟进 Agent · 5 项变化', time: '13:42', to: 'dlg:proposal:t1', un: 1, i: 'sparkles' },
  { id: 'n3', g: '今天', k: '结果', t: '发布公告初稿写好了', x: '周报助手', time: '13:42', to: 'go:reports:p2', un: 1, i: 'file-text' },
  { id: 'n4', g: '今天', k: '系统', t: 'Notion 授权已失效', x: '同类通知已发生 3 次', c: 3, time: '8:12', to: 'go:settings:connectors/notion', i: 'plug' },
  { id: 'n5', g: '昨天', k: '待办', t: '16:30 发布同步，会前准备已完成', x: '日历', time: '17:10', to: 'go:calendar', i: 'calendar' },
  { id: 'n6', g: '更早', k: '结果', t: '供应商周报运行失败', x: '周报助手 · 模型没有响应', time: '12 月 18 日', to: 'go:agents:g2', i: 'bot' }
]
const nun = (n) => V('nu.' + n.id, n.un)
const nleft = () => NT.filter((n) => !V('nh.' + n.id))
M.nrow = (id) => { const n = by(NT, id); return [[nun(n) ? '标为已读' : '标为未读', `rad:nu.${id}:${nun(n) ? '' : 1}`], ['稍后提醒', '', { s: ['1 小时后', '明天早上', '3 天后'].map((x) => [x, `nsn:${id}:${x}`]) }], '-', [V('nh.' + id) ? '放回列表' : '标为已处理', `ndone:${id}`]] }
D.bell = () => { const k = V('nk', '全部'), dn = V('ndn'), l = NT.filter((n) => !!V('nh.' + n.id) === !!dn && (k === '全部' || n.k === k)), un = nleft().filter(nun).length
  return { t: dn ? '已处理' : '通知', c: 'pop', w: 420, h: (dn ? '' : `<span class="xs f3">${un ? '未读 ' + un : ''}</span>`) + mib('ellipsis', '更多', 'nmore'), b: seg('nk', ['全部', '待办', '审阅', '结果', '系统'], '全部') + (['今天', '昨天', '更早'].map((g) => { const r = l.filter((n) => n.g === g); return r.length ? `<p class="cap" style="padding-left:0">${g}</p>` + r.map((n) => `<div class="li it" data-ctx="nrow:${n.id}">${ic(n.i)}<button class="grow" style="text-align:left" data-a="nopen:${n.id}"><span class="blk ${nun(n) ? 'b' : ''}">${n.t}${n.c ? ` <span class="tag" title="同类通知已发生 ${n.c} 次">×${n.c}</span>` : ''}</span><span class="blk xs f3">${n.x} · ${n.time}</span></button>${nun(n) ? '<span class="dot" title="未读"></span>' : ''}<span class="acts">${ib('check', dn ? '放回列表' : '标为已处理', 'ndone:' + n.id)}${mib('ellipsis', '更多操作', 'nrow:' + n.id)}</span></div>`).join('') : '' }).join('') || empty(dn ? '还没有已处理的通知' : '没有新通知', dn ? '标为已处理的通知会留在这里' : '后台任务完成后会出现在这里')) } }
M.nmore = () => [[V('nk', '全部') === '全部' ? '全部标为已读' : '本类全部标为已读', 'nread'], [V('ndn') ? '返回通知' : '看已处理的', 'tog:ndn:'], '-', ['通知设置', 'go:settings:notifications']]
Object.assign(A, {
  bell: () => (S.dlg === 'bell' ? A.undlg() : A.dlg('bell')), nopen: (id) => { S.v['nu.' + id] = 0; A.undlg(); refresh(); run(by(NT, id).to) }, nread: () => { shut(); NT.filter((n) => V('nk', '全部') === '全部' || n.k === V('nk')).forEach((n) => (S.v['nu.' + n.id] = 0)); refresh() },
  ndone: (id) => { shut(); const k = 'nh.' + id, o = S.v[k]; S.v[k] = o ? 0 : 1; refresh(); toast(o ? '已放回列表' : `已处理「${by(NT, id).t}」`, () => { S.v[k] = o; refresh() }) }, nsn: (id, t) => { shut(); S.v['nh.' + id] = 1; refresh(); toast(`已推迟到 ${t}`, () => { S.v['nh.' + id] = 0; refresh() }) }
})

// 反馈：填写 → 预览 → 已收到
D.feedback = () => { const st = V('fbs', '1'), v = V('fbv', {}); return st === '1' ? { t: '发送反馈', w: 580, xa: 'fbx', b: `<p class="s f2">说清楚遇到了什么，比说「不好用」有用得多。</p>${fld('类型', seg('fbt', ['问题', '建议', '其他'], '问题'))}${fld('标题', inp('fb1', '一句话说清是什么事', v.t))}${fld('详细说明', ta('fb2', '做了什么、看到了什么、期望是什么', v.x, 4))}${V('fbt', '问题') === '问题' ? fld('复现频率', seg('fbf', ['每次都有', '偶尔', '只有一次'], '每次都有')) : ''}${fld('图片', btn(V('fbi') ? '截图.png　撤掉' : '选文件', `tog:fbi:`, 'sm', 'image'), '把截图拖进来或直接粘贴；也可以点这里选文件')}${fld('附件', ckl('fbd', '附上诊断包', V('fbdiag', 0), '近 7 天运行日志和已脱敏配置快照，不含邮件正文、附件、通讯录。约 1 分钟。'))}${fld('邮箱（选填）', inp('fb3', '留了才能在有进展时回复你', v.m))}<p class="xs f3">关闭不会丢失已填写的内容　${lnk('查看反馈', 'toast:在浏览器里打开反馈列表')}</p>`, f: btn('取消', 'fbx', 'quiet') + btn('下一步', 'fbn', 'pri') } : st === '2' ? { t: '发送反馈', w: 580, b: `<p class="s f2">下面就是要发出去的全部内容。不想带的可以现在撤掉。</p>${kv('类型', V('fbt', '问题'))}${kv('标题', esc(v.t))}${kv('详细说明', esc(v.x) || '—')}${kv('图片', V('fbi') ? '截图.png　' + lnk('撤掉', 'tog:fbi:') : '没有附图。')}${kv('诊断包', V('fbd', V('fbdiag', 0)) ? '运行日志：近 7 天；配置快照：令牌、密钥、邮箱地址已抹掉　' + lnk('撤掉', 'rad:fbd:') : '没有勾选，不会发送。')}${kv('邮箱', esc(v.m) || '（没留邮箱）')}${kv('自动带上的运行环境', 'MailAgent 5.1.0 · macOS')}`, f: btn('返回修改', 'rad:fbs:1', 'quiet') + btn('发送', 'rad:fbs:3', 'pri') } : { t: '收到了。', b: '<p class="s f2">已提交，编号 FB-0001。能在「查看反馈」里看处理进度。原型里没有真的发送。</p>', f: btn('关闭', 'fbend', 'pri') } }
Object.assign(A, { fbn: () => { const v = { t: $('#fb1').value.trim(), x: $('#fb2').value, m: $('#fb3').value }; if (!v.t) return toast('先写标题'); S.v.fbv = v; S.v.fbs = '2'; drawDlg() }, fbx: () => { if ($('#fb1')) S.v.fbv = { t: $('#fb1').value, x: $('#fb2').value, m: $('#fb3').value }; A.undlg() }, fbend: () => { S.v.fbs = '1'; S.v.fbv = {}; A.undlg() } })

// 横幅：后台断开、数据陈旧、更新就绪。底部演示条里切换
const banner = () => ({ 断开: note('wifi-off', '<b>连不上 MailAgent 后台服务</b><span class="blk xs f3">部分内容没有加载出来。后台恢复后会自动重新加载。</span>', btn('重新检查', 'rad:ban:', 'sm') + ib('x', '关闭', 'rad:ban:')), 陈旧: note('clock', '刷新失败，显示的是 15:20 的数据', btn('重新加载', 'rad:ban:', 'sm')), 更新: note('refresh-cw', '新版本 v5.2.0 已就绪', btn('重启并更新', 'toast:原型里不会真的重启', 'sm') + ib('x', '以后再说', 'rad:ban:')) }[V('ban')] || '')
D.closetab = (t) => ({ t: '这封回复还没发出去', b: `<p class="s f2">「${labelOf(S.d, t)}」里有没发出的草稿。可以存成草稿再关，也可以丢弃。</p>`, f: btn('丢弃', 'closex:' + t, 'quiet') + '<span class="grow"></span>' + btn('取消', 'undlg', 'quiet') + btn('存草稿并关闭', `closex:${t}:1`, 'pri') })
A.closex = (t, keep) => { S.locked.delete(t); S.v['ra.' + t] = ''; S.v.re = ''; A.undlg(); A.close(t); toast(keep ? '已存为草稿' : '已丢弃草稿') }
