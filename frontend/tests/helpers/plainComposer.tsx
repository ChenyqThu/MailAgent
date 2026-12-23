// 最小的发送框：给测运行时和 transport 的用例当「用户按下发送」的入口，不带任何产品界面。

import { ComposerPrimitive, ThreadPrimitive } from '@assistant-ui/react'

export function PlainComposer(): React.JSX.Element {
  return (
    <ComposerPrimitive.Root>
      <ComposerPrimitive.Input />
      <ThreadPrimitive.If running>
        <ComposerPrimitive.Cancel>停止</ComposerPrimitive.Cancel>
      </ThreadPrimitive.If>
    </ComposerPrimitive.Root>
  )
}
