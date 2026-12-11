import { createContext } from 'react'

/** 对话输入框出现时要不要自动拿走焦点。用 J / K 连着切换成员或记录时关掉，否则下一下按键会
 *  打进输入框。 */
export const ComposerAutoFocusContext = createContext(true)
