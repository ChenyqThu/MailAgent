// 图鉴卡片的播放控制：挂载时播一次；点「重播」播一次；
// 依赖（令牌值、速度、减少动效）变化后，停下 autoReplayDelay 再自动播一次——拖滑杆时演示立刻跟着变。

import { useCallback, useEffect, useRef, useState } from 'react'

import { useKnobs } from '../../lab'
import { knobs } from './tokens'

export interface Playback {
  /** 每播一次加一；演示把它放进 effect 依赖或 key 里 */
  playKey: number
  replay(): void
}

export function usePlayback(deps: readonly unknown[]): Playback {
  const { autoReplayDelay } = useKnobs(knobs)
  const [playKey, setPlayKey] = useState(1)
  const depsKey = JSON.stringify(deps)
  const first = useRef(true)

  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const t = window.setTimeout(() => setPlayKey((k) => k + 1), autoReplayDelay)
    return () => window.clearTimeout(t)
    // depsKey 是 deps 的序列化，变了才重播
  }, [depsKey, autoReplayDelay])

  const replay = useCallback(() => setPlayKey((k) => k + 1), [])
  return { playKey, replay }
}
