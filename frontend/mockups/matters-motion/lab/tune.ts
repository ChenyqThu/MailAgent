// 「调参」入口：从场景里打开调参面板并滚到某个令牌组。

import { useCallback } from 'react'

import { useLabStore } from './store'
import type { CoreTokenName } from './tokens'

export function useTuneToken(): (name: CoreTokenName) => void {
  const focusGroup = useLabStore((s) => s.focusGroup)
  return useCallback((name: CoreTokenName) => focusGroup(`token:${name}`), [focusGroup])
}
