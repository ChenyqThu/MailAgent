// 页面和对象把自己的命令登记到 ⌘K。单独成文件，设置页这类轻量组件引用它时不会把全局命令的依赖一起带进来。

import { useEffect, useId, useRef, type RefObject } from 'react'

import {
  isPaletteCommandAvailable,
  useCommandContext,
  type PaletteCommand,
  type PaletteCommandLevel,
  type PaletteCommandRegistration
} from '@shared/state/command-context'

export interface RegisterPaletteCommandsOptions {
  /** 组标题，已翻译。对象级写清是哪个对象，如「这封邮件 · 主题」。 */
  title: string
  /** 默认 'object'。 */
  level?: PaletteCommandLevel
  /** 对象还没加载好、或显示的还是上一个对象时传 false，命令整组不出现。 */
  enabled?: boolean
  /** 这组命令所属的区域（面板、标签页的根节点）。区域看不见时这组命令不出现在 ⌘K 里。 */
  root?: RefObject<HTMLElement | null>
  /** useKeymapAction 内部用；页面手工登记不传。 */
  source?: PaletteCommandRegistration['source']
}

/**
 * 把当前对象或页面的命令登记到 ⌘K，卸载时自动撤下。
 *
 *   useRegisterPaletteCommands('email', commands, { title: t('palette.context.email', { subject }) })
 *   // 常驻但会被切到后台的面板：传 root，看不见时命令不出现
 *   useRegisterPaletteCommands('group', commands, { title, root: paneRef })
 *
 * - `commands` 可以每次渲染新建，不用 memo；执行的总是最近一次渲染给的 `run`。
 * - 必须写在组件提前 return 之前。
 * - 面板会先关闭再调 `run`；`run` 里自己提示失败。
 */
export function useRegisterPaletteCommands(
  scope: string,
  commands: readonly PaletteCommand[],
  { title, level = 'object', enabled = true, root, source }: RegisterPaletteCommandsOptions
): void {
  const key = `${scope}:${useId()}`
  const latest = useRef(commands)
  useEffect(() => {
    latest.current = commands
  })

  const signature = JSON.stringify(
    commands.map((c) => [c.id, c.label, c.keywords, c.shortcut, c.enabled, c.requires])
  )
  useEffect(() => {
    const visible = enabled ? latest.current.filter(isPaletteCommandAvailable) : []
    const { register, unregister } = useCommandContext.getState()
    if (visible.length === 0) {
      unregister(key)
      return
    }
    register({
      key,
      level,
      title,
      source,
      root,
      commands: visible.map((command) => ({
        ...command,
        run: () => latest.current.find((c) => c.id === command.id)?.run()
      }))
    })
  }, [key, level, title, enabled, signature, source, root])

  useEffect(() => () => useCommandContext.getState().unregister(key), [key])
}
