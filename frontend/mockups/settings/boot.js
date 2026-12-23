// 小样控制：说明的两种样子
const drawCtl = () => {
  const ctl = document.createElement('span')
  ctl.className = 'artctl'
  ctl.innerHTML = `<b>每页开头</b>${seg('art', [['b', '小插图'], ['a', '动态图标']], 'b')}`
  document.querySelector('#strip .artctl')?.remove()
  document.getElementById('strip').prepend(ctl)
}
const playIcon = () => { const b = document.querySelector('[data-play]'); if (b) b.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })) }
let seen = ''
new MutationObserver(() => {
  queueMicrotask(drawCtl)
  const k = S.d + S.id[S.d] + V('art', 'b')
  if (k !== seen) { seen = k; requestAnimationFrame(playIcon) }
}).observe(document.getElementById('main'), { childList: true })
// 每次重新画插图时重播：鼠标移进说明区
document.addEventListener('pointerover', (e) => {
  const s = e.target.closest?.('.intro')?.querySelector('.scene')
  if (!s || s.dataset.hot) return
  s.dataset.hot = 1; s.classList.remove('run'); void s.offsetWidth; s.classList.add('run')
  s.closest('.intro').addEventListener('pointerleave', () => delete s.dataset.hot, { once: true })
})
// 大标题滚出去以后，操作条补上子页名
document.addEventListener('scroll', () => {
  const h = document.querySelector('#main h1'), c = document.querySelector('.crumb')
  if (h && c) c.hidden = h.getBoundingClientRect().bottom > c.parentElement.getBoundingClientRect().bottom
}, true)
go('settings', decodeURIComponent(location.hash.slice(1)) || 'ai/rules')
