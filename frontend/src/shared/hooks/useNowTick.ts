import { useEffect, useState } from 'react'

/** 每 tickMs 强制 re-render 一次，让「X 分钟前」、到期分档这类依赖此刻的显示自然走时。
 *  lazy init 把 Date.now() 移出 render body（react-hooks/purity 禁止 render 期间调 impure
 *  函数）；interval 回调里的 setNow 在事件回调里，不在 render 期。 */
export function useNowTick(tickMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), tickMs)
    return () => clearInterval(id)
  }, [tickMs])
  return now
}
