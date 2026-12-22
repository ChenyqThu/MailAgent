// 发送前的确认框。只在有外部收件人、收件人很多或有附件没传上去时出现（判断在
// ComposePanel），所以这里要把这几样说清楚：谁是外部的、哪些附件不会带上。

import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { Globe, SendIcon, TriangleAlert } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'

import { isExternalAddress } from './externalAddress'
import { SEND_UNDO_SECONDS } from './pendingSends'
import { RecipientAvatar } from './recipient-avatar'

/** 收件人（含抄送、密送）超过这个数，发送前要确认。 */
export const MANY_RECIPIENTS = 10

interface SendProps {
  open: boolean
  to: string[]
  cc: string[]
  bcc: string[]
  attachments: number
  /** 上传失败、不会随信发出的附件数。 */
  failedAttachments: number
  pending: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function SendConfirmDialog({
  open,
  to,
  cc,
  bcc,
  attachments,
  failedAttachments,
  pending,
  onConfirm,
  onCancel
}: SendProps): React.ReactElement {
  const { t } = useTranslation()
  const recipientCount = to.length + cc.length + bcc.length
  const externalCount = [...to, ...cc, ...bcc].filter((addr) => isExternalAddress(addr)).length
  // 先说这次为什么要确认，再说发出后还能撤销。附件没传上去的原因在下面单列。
  const reasons = [
    externalCount > 0 ? t('compose.sendConfirm.externalReason', { n: externalCount }) : null,
    recipientCount > MANY_RECIPIENTS
      ? t('compose.sendConfirm.manyReason', { n: recipientCount, max: MANY_RECIPIENTS })
      : null,
    t('compose.sendConfirm.body', { seconds: SEND_UNDO_SECONDS })
  ].filter((line): line is string => line !== null)
  // 收件人多时分两段展示：默认只渲染前 VISIBLE 个 chip + 「+N more」按钮，
  // 点击后展开全部。配合 DialogContent 的 max-h-[85vh] + 中段 overflow-y-auto，
  // 任意数量收件人都不会把 footer 的 Send 按钮挤出视口。
  const [showAll, setShowAll] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // 打开确认框的就是 ⌘↩，再按一次即确认；按住不放的重复事件不算。
  useKeymapShortcut(
    'composeSend',
    useCallback(
      (evt) => {
        evt.preventDefault()
        if (!evt.repeat && !pending) onConfirm()
        return true
      },
      [pending, onConfirm]
    ),
    { enabled: open, allowInEditable: true }
  )
  const VISIBLE = 8
  const hiddenCount = recipientCount - VISIBLE
  // 按 收件人 / 抄送 / 密送 分组列出：确认框里看到的分组就是服务端实际的投递方式。
  let budget = showAll ? recipientCount : VISIBLE
  const groups = [
    { key: 'to', label: t('compose.to'), addrs: to },
    { key: 'cc', label: t('compose.cc'), addrs: cc },
    { key: 'bcc', label: t('compose.bcc'), addrs: bcc }
  ]
    .map((g) => {
      const shown = g.addrs.slice(0, Math.max(0, budget))
      budget -= shown.length
      return { ...g, shown }
    })
    .filter((g) => g.shown.length > 0)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onCancel()}>
      {/* grid-rows-[auto_1fr_auto] 依赖恰好 3 个直接 grid 子 (header / 滚动区 /
          footer)；将来在 DialogContent 下再加第 4 个直接子会破坏行映射、重新溢出。 */}
      <DialogContent
        dismiss={pending ? { dirty: true } : 'free'}
        className="max-w-[460px] max-h-[85vh] grid-rows-[auto_1fr_auto]"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          confirmRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('compose.sendConfirm.title', { n: recipientCount })}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {reasons.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </DialogDescription>
        </DialogHeader>

        {/* 中段 (1fr 行) 可滚动：min-h-0 让 grid 子项允许收缩到内容以下,
            overflow-y-auto 在收件人超量时给 chip 区滚动条而非撑高弹窗。 */}
        <div
          ref={listRef}
          tabIndex={-1}
          className="min-h-0 overflow-y-auto scrollbar-thin focus:outline-none"
        >
          {recipientCount > 0 && (
            <div className="flex flex-col gap-2">
              {groups.map((g) => (
                <div key={g.key} className="flex items-start gap-2">
                  <span className="w-12 shrink-0 text-aux leading-6 text-ink-fg-2">{g.label}</span>
                  <div className="flex flex-wrap gap-1.5 min-w-0">
                    {g.shown.map((addr, i) => (
                      <Chip
                        key={`${addr}-${i}`}
                        data-recipient-chip
                        leading={<RecipientAvatar name="" email={addr} size={16} />}
                        trailing={
                          isExternalAddress(addr) && (
                            <span className="inline-flex items-center gap-1 text-warn">
                              <Globe aria-hidden />
                              {t('compose.sendConfirm.external')}
                            </span>
                          )
                        }
                        title={addr}
                      >
                        {addr}
                      </Chip>
                    ))}
                  </div>
                </div>
              ))}
              {recipientCount > VISIBLE && !showAll && (
                <Chip
                  className="ml-14 self-start"
                  onClick={() => {
                    setShowAll(true)
                    // 这个按钮展开后就没了，焦点交给列表：方向键接着能滚。
                    listRef.current?.focus()
                  }}
                >
                  {t('compose.sendConfirm.moreRecipients', { n: hiddenCount })}
                </Chip>
              )}
            </div>
          )}

          {attachments > 0 && (
            <div className="mt-3 text-aux text-ink-fg-2">
              {t('compose.sendConfirm.attachments', { n: attachments })}
            </div>
          )}
          {failedAttachments > 0 && (
            <div className="mt-1.5 flex items-start gap-1.5 text-aux text-ink-fg-1">
              <TriangleAlert size={14} aria-hidden className="mt-[3px] shrink-0 text-warn" />
              {t('compose.sendConfirm.failedAttachments', { n: failedAttachments })}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
            {t('compose.cancel')}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            pending={pending}
            pendingLabel={t('compose.toast.sending')}
          >
            <SendIcon />
            {t('compose.sendConfirm.confirm', { n: recipientCount })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
