// 窗口宽度档位。CSS 里的断点必须与这里一致（mockup.css 的 @media 同值）。
//
//   ≥ 1280  三列：导航 | 舞台 | 调参面板
//   < 1280  调参面板改成浮在舞台右侧的抽屉，不再占一列
//   < 1100  强调色色板收进一个小弹层；顶栏分段控件用短标签
//   < 960   左侧导航收起，换成顶栏里的场景下拉
//   < 800   舞台允许横向滚动（整页不滚）

import { useSyncExternalStore } from 'react'

export const DRAWER_QUERY = '(max-width: 1279.98px)'
export const COMPACT_QUERY = '(max-width: 1099.98px)'
export const NAV_TOP_QUERY = '(max-width: 959.98px)'

function subscribe(query: string, cb: () => void): () => void {
  const mq = window.matchMedia(query)
  mq.addEventListener('change', cb)
  return () => mq.removeEventListener('change', cb)
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => subscribe(query, cb),
    () => window.matchMedia(query).matches,
    () => false
  )
}

/**
 * 页面里是否发生过用户操作（点击、按键、触摸）。托管页面在 iframe 里，没有用户激活时浏览器的
 * 权限策略不允许程序调用 focus()，会在控制台报 `focus-without-user-activation`。
 * 不支持 userActivation 的环境照旧允许。
 */
export function hasUserActivation(): boolean {
  const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation
  return ua ? ua.hasBeenActive : true
}
