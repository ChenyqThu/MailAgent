// 输入框的主按钮：发送和停止是同一颗，始终挂着，只换图标、名称和行为，焦点和悬停不会丢。
//
// 有能发的内容就是发送（直接发，或在排队模式下加入队列）；没有、而 AI 正在回答就是停止；都不是
// 就是置灰的发送。AI 在回答而排队用不了（或被禁发）时有草稿也是停止：不能既发不了又停不了。
//
// 🔴 排队模式下绝不能走到库的 `send()`：排队模式有两档 isRunning 为假（待决审批 / 后台 run），
// 那两档库会真的把这一轮发出去，与 stash 的审批抢 run lease（409）或起一条竞争 run。
//
// 🔴 置灰用 aria-disabled，不用 disabled：发出去到 AI 开始回答之间会置灰一下，原生 disabled 会把
// 焦点丢掉；它也收不到 mousedown，点一下就把输入框的焦点带走。

import { useTranslation } from 'react-i18next'
import { useAui, useAuiState } from '@assistant-ui/react'

import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { ArrowUpIcon, StopIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'

import { useChatComposerControls } from './composerControlsContext'
import { enqueueComposerText, isQueueModeActive } from './composerQueue.lib'

const ICON =
  'col-start-1 row-start-1 transition-[opacity,transform] duration-fast motion-reduce:transition-none'
const ICON_HIDDEN = 'scale-75 opacity-0'

export function ComposerPrimaryButton(): React.JSX.Element {
  const { t } = useTranslation()
  const aui = useAui()
  const controls = useChatComposerControls()
  const running = useAuiState((s) => s.thread.isRunning)
  const canSend = useAuiState((s) => s.composer.canSend)
  const hasText = useAuiState((s) => s.composer.text.trim() !== '')

  const answering = running || controls?.backgroundActive === true
  const queueing = isQueueModeActive(controls)
  // 队列只收文字，附件排不进去。
  const sendable = controls?.sendDisabled !== true && (queueing ? hasText : canSend && !answering)
  const action = sendable ? (queueing ? 'queue' : 'send') : answering ? 'stop' : null

  const onClick = (e: React.MouseEvent): void => {
    // 双击：第一下发出去后这里已经是停止，第二下不能把刚开始的回答停掉。
    if (e.detail > 1) return
    if (action === 'send') aui.composer.send()
    else if (action === 'queue') void enqueueComposerText(aui, controls)
    else if (action === 'stop') {
      if (running) aui.composer.cancel()
      else controls?.onStopBackgroundRun?.()
    }
  }

  const stopping = action === 'stop'
  const label = t(
    stopping
      ? 'chat.composer.stop'
      : action === 'queue'
        ? 'chat.composer.queue'
        : 'chat.composer.send'
  )
  // Esc 只停得了前台的回答。
  const tip =
    action === 'queue' && running
      ? {
          text: t('chat.composer.queueWhileAnswering', {
            sendKey: shortcutDisplay('sendChat'),
            stopKey: shortcutDisplay('chatStop')
          })
        }
      : {
          text: label,
          shortcut: stopping ? (running ? ('chatStop' as const) : undefined) : ('sendChat' as const)
        }

  return (
    <HoverTip {...tip} portal className="shrink-0">
      <Button
        type="button"
        size="icon"
        data-composer-primary={action ?? 'idle'}
        aria-label={label}
        aria-disabled={action === null}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        className="size-7 bg-ink-fg text-ink-1 transition-[background-color,opacity,transform] hover:bg-ink-fg-1 aria-disabled:cursor-default aria-disabled:opacity-25 aria-disabled:hover:bg-ink-fg aria-disabled:active:scale-100"
      >
        <span className="grid place-items-center">
          <span className={cn(ICON, stopping && ICON_HIDDEN)}>
            <ArrowUpIcon strokeWidth={2} />
          </span>
          <span className={cn(ICON, !stopping && ICON_HIDDEN)}>
            <StopIcon />
          </span>
        </span>
      </Button>
    </HoverTip>
  )
}
