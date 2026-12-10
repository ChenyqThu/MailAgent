// 档案页的动作键：c 写邮件、h 隐藏 / 取消隐藏、m 合并，作用于右侧打开的这个人。
// 做成组件是因为只有档案已经读出来、且没被合并掉时才注册。

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'

import { contactKeysYield } from '../useContactKeyboardNav'

export function ContactActionKeys({
  onCompose,
  onToggleHidden,
  onMerge
}: {
  onCompose(): void
  onToggleHidden(): void
  onMerge?: () => void
}): null {
  const handle =
    (run: (() => void) | undefined) =>
    (evt: KeyboardEvent): boolean => {
      if (run === undefined || evt.repeat || contactKeysYield(evt.target)) return false
      evt.preventDefault()
      run()
      return true
    }
  useKeymapShortcut('contactsCompose', handle(onCompose))
  useKeymapShortcut('contactsHide', handle(onToggleHidden))
  useKeymapShortcut('contactsMerge', handle(onMerge))
  return null
}
