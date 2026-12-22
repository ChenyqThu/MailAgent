// 毛绒款身体。只经 BotAvatar 的 React.lazy 引入：素材的贴图有几 MB，
// 默认的扁平款不能把它们带进首屏代码。

import { useEffect, useRef, useState } from 'react'
import { PlushBot, type PlushBotProps } from '@meowsora/bloub-react/plush'

import { BotSilhouette } from './BotSilhouette'
import type { BotShape } from './shapes'

/** 贴图解码和着色是异步的，第一张身体贴图画出来之前返回 false */
function useTextureReady(): [React.RefObject<HTMLSpanElement | null>, boolean] {
  const ref = useRef<HTMLSpanElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node || ready) return
    const check = (event: Event): void => {
      const target = event.target as Element
      if (target.tagName === 'image' && !target.closest('[visibility="hidden"]')) setReady(true)
    }
    // load 不冒泡，用捕获
    node.addEventListener('load', check, true)
    return () => node.removeEventListener('load', check, true)
  }, [ready])
  return [ref, ready]
}

export default function PlushBody(
  props: PlushBotProps & { shape: BotShape; color: string }
): React.JSX.Element {
  const [ref, ready] = useTextureReady()
  return (
    <span ref={ref} className="absolute inset-0" data-bot-plush={ready ? 'ready' : 'loading'}>
      {!ready && <BotSilhouette shape={props.shape} color={props.color} />}
      <PlushBot {...props} className="relative block overflow-visible" />
    </span>
  )
}
