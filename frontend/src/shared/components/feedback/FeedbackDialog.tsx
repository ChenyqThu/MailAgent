// 快捷反馈弹窗（task 08-27-l4-tab-workspace P4a + 08-31 dogfood 修正）。全局单实例，
// 入口在设置域二级栏底部。
//
// 两步：
//   ① 填 —— 类型三选一 · 标题（必填）· 详细说明 · 复现频率（🔴 只在「问题」类出现）·
//            附件（图片：拖进来 / ⌘V 粘贴 / 点选，可多张；诊断包：默认跟随设置里那一行开关）·
//            邮箱（**预填当前账户邮箱**，可改）· 自动带上的运行环境（**只读但看得见**）
//   ② 确认要发什么 —— 逐项列出要发的全部内容。
//      🔴 图片和诊断包都能在这一步撤掉，**撤掉要真的改 payload**（state 里把它去掉 → submit 不传
//         那一项），不是只改个 class。
//
// 🔴 失败可见：submit 失败一律显示「没发出去」+ 「打开表单页手动提交」的降级入口。
//    /api/v3 是 Notion 的私有 API，失效会是静默的 —— 把错误吞成一句「已提交」是这批
//    最不能出的错。
//
// 🔴 诊断包不在第一步就组装（约 1 分钟）：勾上只是记下意图，进第二步才开始组装并显示进度。
//
// 08-31 dogfood 改了三件（owner 的原话是「都没做」，其实是「做了但看不见 / 一发就炸」）：
//   · 版本从末尾那行灰字提成独立的只读行；
//   · 邮箱预填 settings.userEmail（= 后端 .env 的 USER_EMAIL，激活账户那个）；
//   · 「截取当前屏幕」删掉 —— 它截到的恒是这个弹窗自己；图片改成拖 / 粘 / 点选。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'

import { cn } from '@shared/lib/cn'
import { errorMessage, readableIpcError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import {
  CircleAlert,
  ExternalLinkIcon,
  ImagePlus,
  Loader2,
  TriangleAlert,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { StatusText } from '@shared/components/ui/StatusText'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useFeedbackStore } from '@shared/state/feedback'
import {
  FEEDBACK_FREQ_LABEL_KEYS,
  FEEDBACK_FREQUENCIES,
  FEEDBACK_KIND_LABEL_KEYS,
  FEEDBACK_KINDS,
  type FeedbackFrequency,
  type FeedbackKind
} from '@shared/feedback/contract'
import type { FeedbackDiagnostics, FeedbackImage } from '@shared/api/types'

type Step = 'form' | 'confirm' | 'done'

function formatBytes(n: number): string {
  if (n <= 0) return '—'
  const mb = n / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

/** File → 提交用的 base64。分块拼是因为 `String.fromCharCode(...buf)` 在几百 KB 上会爆栈。 */
async function fileToImage(file: File): Promise<FeedbackImage> {
  const buf = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < buf.length; i += CHUNK) {
    binary += String.fromCharCode(...buf.subarray(i, i + CHUNK))
  }
  return {
    // 粘贴来的截图常常没有文件名，给一个带扩展名的（Notion 按扩展名放行，见 contract.ts）。
    name: file.name && file.name.includes('.') ? file.name : `image-${Date.now()}.png`,
    type: file.type || 'image/png',
    dataBase64: btoa(binary),
    bytes: buf.byteLength
  }
}

export function FeedbackDialog(): React.ReactElement | null {
  const api = useMailApi()
  const open = useFeedbackStore((s) => s.open)
  const openSeq = useFeedbackStore((s) => s.openSeq)
  const closeDialog = useFeedbackStore((s) => s.closeDialog)
  // 远程 web 没有这个面（诊断包 / 绕 CSP 提交都要主进程），整块不挂。
  if (!api.feedback) return null
  return (
    <Dialog open={open} onOpenChange={(v) => !v && closeDialog()}>
      {/* 草稿靠这个组件一直挂着留住；`key={openSeq}` 只在上一份发出之后才变（见 store）。
          不用 `{open ? … : null}` —— 那会丢草稿，也会把关闭动画一起吃掉。 */}
      <FeedbackDialogBody key={openSeq} onClose={closeDialog} />
    </Dialog>
  )
}

function FeedbackDialogBody({ onClose }: { onClose: () => void }): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const attachDefault = useFeedbackStore((s) => s.attachDiagnosticsDefault)
  const open = useFeedbackStore((s) => s.open)
  const markSent = useFeedbackStore((s) => s.markSent)
  const route = useRouterState({ select: (s) => s.location.pathname })

  // 当前账户邮箱 —— settings.get() 每次读都会从 .env 的 USER_EMAIL 带上（Sidebar 的账户头
  // 用的是同一份缓存，这里不新增端点也不另存一份）。
  const { data: settings } = useQuery({
    queryKey: qk.settings.all(),
    queryFn: () => api.settings.get(),
    staleTime: 60_000
  })

  const [step, setStep] = React.useState<Step>('form')
  const [kind, setKind] = React.useState<FeedbackKind>('问题')
  const [title, setTitle] = React.useState('')
  const [detail, setDetail] = React.useState('')
  const [freq, setFreq] = React.useState<FeedbackFrequency>('偶发')
  // null = 用户还没动过它 → 显示账户邮箱。用派生值而不是 effect 回填，省掉一次级联渲染
  // （settings 是异步到的，effect 版本会在到达时把用户刚敲的字覆盖掉）。
  const [emailEdit, setEmailEdit] = React.useState<string | null>(null)
  const email = emailEdit ?? settings?.userEmail ?? ''
  const [images, setImages] = React.useState<FeedbackImage[]>([])
  // null = 没动过勾选框 → 跟随「设置 › 通用 › 诊断」里的默认值。
  const [diagnosticsEdit, setDiagnosticsEdit] = React.useState<boolean | null>(null)
  const wantDiagnostics = diagnosticsEdit ?? attachDefault
  const [dragOver, setDragOver] = React.useState(false)

  const [contextLine, setContextLine] = React.useState('')
  const [diagnostics, setDiagnostics] = React.useState<FeedbackDiagnostics | null>(null)
  const [diagBusy, setDiagBusy] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [diagError, setDiagError] = React.useState<string | null>(null)
  const [receipt, setReceipt] = React.useState('')

  const feedback = api.feedback

  // 「自动带上」那一行由主进程算（与真正写进 payload 的是同一个函数）—— 异步取一次。
  React.useEffect(() => {
    if (!feedback) return
    let cancelled = false
    void feedback
      .context(route)
      .then((line) => {
        if (!cancelled) setContextLine(line)
      })
      .catch(() => {
        /* 取不到就留空，界面显示 '—'；不阻断提交（提交侧自己会再算一次） */
      })
    return () => {
      cancelled = true
    }
  }, [feedback, route])

  // 关着的时候发完的那一份先不换：用户下次打开要能看到回执。
  React.useEffect(() => {
    if (open && step === 'done') markSent()
  }, [open, step, markSent])

  // 父组件已确认 feedback 面存在；这里是类型收窄。
  if (!feedback) return <></>

  const isProblem = kind === '问题'
  const canNext = title.trim().length > 0

  const addFiles = async (files: FileList | File[] | null): Promise<void> => {
    const picked = Array.from(files ?? []).filter((f) => f.type.startsWith('image/'))
    if (picked.length === 0) return
    const added = await Promise.all(picked.map(fileToImage))
    setImages((prev) => [...prev, ...added])
  }

  /** 进第二步：这时才真去组装诊断包（约 1 分钟，要有进度）。 */
  const goConfirm = async (): Promise<void> => {
    setError(null)
    setDiagError(null)
    setStep('confirm')
    if (wantDiagnostics && !diagnostics) {
      setDiagBusy(true)
      try {
        setDiagnostics(await feedback.diagnostics())
      } catch (e) {
        // 诊断包组装失败不阻断提交：撤掉这一项照样能发（并明说为什么没带上）。
        setDiagError(t('feedback.dialog.diagFailed', { error: errorMessage(e) }))
        setDiagnosticsEdit(false)
      } finally {
        setDiagBusy(false)
      }
    }
  }

  const submit = async (): Promise<void> => {
    setSubmitting(true)
    setError(null)
    try {
      const res = await feedback.submit({
        kind,
        title: title.trim(),
        detail: detail.trim() || undefined,
        // 🔴 只有「问题」类才带复现频率 —— 与 contract 的判据同向（那边是最后一道）。
        freq: isProblem ? freq : undefined,
        email: email.trim() || undefined,
        route,
        // 🔴 撤掉 = 那一项真的不在 payload 里。图片全撤掉后整个键都不出现。
        images:
          images.length > 0
            ? images.map((img) => ({
                name: img.name,
                type: img.type,
                dataBase64: img.dataBase64
              }))
            : undefined,
        diagnosticsPath: diagnostics?.path
      })
      setReceipt(res.submissionBlockId)
      setStep('done')
    } catch (e) {
      setError(readableIpcError(e))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DialogContent
      dismiss={{
        dirty:
          submitting ||
          (step !== 'done' && (title.trim() !== '' || detail.trim() !== '' || images.length > 0))
      }}
      className="max-w-[580px]"
      // 粘贴挂在整个弹窗上：用户刚截完图，光标多半还在标题或说明框里。
      onPaste={(e) => void addFiles(e.clipboardData?.files ?? null)}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        void addFiles(e.dataTransfer?.files ?? null)
      }}
    >
      <>
        <DialogHeader>
          <DialogTitle>
            {t(step === 'done' ? 'feedback.dialog.doneHint' : 'feedback.dialog.title')}
          </DialogTitle>
          <DialogDescription>
            {step === 'form'
              ? t('feedback.dialog.step1Hint')
              : step === 'confirm'
                ? t('feedback.dialog.step2Hint')
                : t('feedback.dialog.receipt', { id: receipt })}
          </DialogDescription>
        </DialogHeader>

        {step === 'form' ? (
          <div className="-mr-2 max-h-[68vh] overflow-y-auto pr-2 scrollbar-thin">
            <Field label={t('feedback.dialog.kind')}>
              <SegmentedControl<FeedbackKind>
                value={kind}
                onChange={setKind}
                ariaLabel={t('feedback.dialog.kind')}
                options={FEEDBACK_KINDS.map((k) => ({
                  value: k,
                  label: t(FEEDBACK_KIND_LABEL_KEYS[k])
                }))}
              />
            </Field>

            <Field label={t('feedback.dialog.titleField')} required>
              <Input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('feedback.dialog.titlePlaceholder')}
                aria-label={t('feedback.dialog.titleField')}
              />
            </Field>

            <Field label={t('feedback.dialog.detail')}>
              <textarea
                value={detail}
                rows={3}
                onChange={(e) => setDetail(e.target.value)}
                placeholder={t('feedback.dialog.detailPlaceholder')}
                aria-label={t('feedback.dialog.detail')}
                className="input-surface block w-full resize-y rounded-[var(--r-ctl)] border border-ink-border px-3 py-1.5 text-aux text-ink-fg transition-colors duration-fast scrollbar-thin placeholder:text-ink-fg-3 focus-visible:border-coral/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              />
            </Field>

            {/* 🔴 复现频率整段只在「问题」类出现：建议和咨询没有「复现」这回事。 */}
            {isProblem ? (
              <Field label={t('feedback.dialog.freq')}>
                <SegmentedControl<FeedbackFrequency>
                  value={freq}
                  onChange={setFreq}
                  ariaLabel={t('feedback.dialog.freq')}
                  options={FEEDBACK_FREQUENCIES.map((f) => ({
                    value: f,
                    label: t(FEEDBACK_FREQ_LABEL_KEYS[f])
                  }))}
                />
              </Field>
            ) : null}

            {/* 🔴 附件排在邮箱 / 运行环境**前面**是有意的：窗口最矮 600px 时下面会被裁掉，
                附件必须在首屏里。邮箱与运行环境都是自动填好的，滚不滚到都不影响提交。 */}
            <Field label={t('feedback.dialog.attachments')}>
              <label
                className={cn(
                  'flex min-h-8 cursor-pointer items-center gap-2 rounded-[var(--r-ctl)] border border-dashed px-3 py-1.5 text-aux text-ink-fg-2 transition-colors duration-fast',
                  'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-coral/70',
                  dragOver
                    ? 'border-coral/60 bg-ink-3 text-ink-fg'
                    : 'border-ink-border hover:bg-ink-3 hover:text-ink-fg'
                )}
              >
                <ImagePlus size={15} strokeWidth={1.75} className="shrink-0" />
                <span>{t('feedback.dialog.imagesHint')}</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="sr-only"
                  aria-label={t('feedback.dialog.imagesLabel')}
                  onChange={(e) => {
                    void addFiles(e.target.files)
                    // 同一个文件连选两次也要触发 change。
                    e.target.value = ''
                  }}
                />
              </label>
              {images.length > 0 ? (
                <ImageStrip
                  images={images}
                  onRemove={(i) => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                  removeLabel={t('feedback.dialog.remove')}
                  className="mt-3"
                />
              ) : null}

              {/* 诊断包。🔴 它在第一步就要**看得见**（一屏之内），勾了才在第二步组装。 */}
              <label className="mt-2.5 flex items-start gap-2 text-aux text-ink-fg">
                <Checkbox
                  className="mt-0.5"
                  checked={wantDiagnostics}
                  onCheckedChange={(v) => {
                    setDiagnosticsEdit(v)
                    if (!v) setDiagnostics(null)
                  }}
                />
                <span>
                  {t('feedback.dialog.attachDiagnostics')}
                  <span className="block text-ink-fg-2">{t('feedback.dialog.diagHelper')}</span>
                </span>
              </label>
            </Field>

            <Field label={t('feedback.dialog.email')}>
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmailEdit(e.target.value)}
                placeholder={t('feedback.dialog.emailPlaceholder')}
                aria-label={t('feedback.dialog.email')}
              />
            </Field>

            {/* 🔴 运行环境要在第一步就看得见，不能只写在末尾的提示里。 */}
            <Field label={t('feedback.dialog.autoContextTitle')}>
              <p className="py-1.5 text-aux text-ink-fg-2">{contextLine || '—'}</p>
            </Field>
          </div>
        ) : step === 'confirm' ? (
          <div className="-mr-2 max-h-[68vh] overflow-y-auto pr-2 scrollbar-thin">
            <dl>
              <Item label={t('feedback.dialog.kind')}>{t(FEEDBACK_KIND_LABEL_KEYS[kind])}</Item>
              <Item label={t('feedback.dialog.titleField')}>{title.trim()}</Item>
              <Item label={t('feedback.dialog.detail')}>{detail.trim() || '—'}</Item>
              {isProblem ? (
                <Item label={t('feedback.dialog.freq')}>{t(FEEDBACK_FREQ_LABEL_KEYS[freq])}</Item>
              ) : null}
              <Item label={t('feedback.dialog.imagesLabel')}>
                {images.length > 0 ? (
                  <ImageStrip
                    images={images}
                    onRemove={(i) => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                    removeLabel={t('feedback.dialog.remove')}
                    className="pt-1.5"
                  />
                ) : (
                  <span className="text-ink-fg-2">{t('feedback.dialog.imagesSkipped')}</span>
                )}
              </Item>
              <Item
                label={t('feedback.dialog.diagTitle')}
                action={
                  diagnostics ? (
                    <Button variant="ghost" size="sm" onClick={() => setDiagnostics(null)}>
                      {t('feedback.dialog.remove')}
                    </Button>
                  ) : null
                }
              >
                {diagnostics ? (
                  <ul>
                    <li>{t('feedback.dialog.diagLogs')}</li>
                    <li>{t('feedback.dialog.diagRedacted')}</li>
                    <li>{t('feedback.dialog.diagExcluded')}</li>
                    <li>{t('feedback.dialog.diagRenamed')}</li>
                    <li className="tabular-nums text-ink-fg-2">{formatBytes(diagnostics.bytes)}</li>
                  </ul>
                ) : diagBusy ? (
                  <StatusText
                    icon={<Loader2 className="animate-spin motion-reduce:animate-none" />}
                  >
                    {t('feedback.dialog.diagBusy')}
                  </StatusText>
                ) : diagError ? (
                  <span className="flex items-start gap-1.5 text-warn">
                    <TriangleAlert size={14} className="mt-[3px] shrink-0" aria-hidden />
                    {diagError}
                  </span>
                ) : (
                  <span className="text-ink-fg-2">{t('feedback.dialog.diagSkipped')}</span>
                )}
              </Item>
              <Item label={t('feedback.dialog.emailLabel')}>
                {email.trim() || (
                  <span className="text-ink-fg-2">{t('feedback.dialog.emailNone')}</span>
                )}
              </Item>
              <Item label={t('feedback.dialog.autoContextTitle')}>{contextLine || '—'}</Item>
            </dl>

            {error ? <Failure text={error} onOpenForm={() => void feedback.openForm()} /> : null}
          </div>
        ) : email.trim() ? (
          <p className="text-aux text-ink-fg-2">{t('feedback.dialog.receiptEmail')}</p>
        ) : null}

        <DialogFooter>
          {step !== 'done' ? (
            <span className="mr-auto self-center text-aux text-ink-fg-2">
              {t('feedback.dialog.draftKept')}
            </span>
          ) : null}
          {step === 'form' ? (
            <>
              <Button variant="ghost" onClick={onClose}>
                {t('feedback.dialog.cancel')}
              </Button>
              <Button disabled={!canNext} onClick={() => void goConfirm()}>
                {t('feedback.dialog.next')}
              </Button>
            </>
          ) : step === 'confirm' ? (
            <>
              <Button variant="ghost" onClick={() => setStep('form')}>
                {t('feedback.dialog.back')}
              </Button>
              <Button pending={submitting} disabled={diagBusy} onClick={() => void submit()}>
                {t('feedback.dialog.send')}
              </Button>
            </>
          ) : (
            <Button onClick={onClose}>{t('feedback.dialog.close')}</Button>
          )}
        </DialogFooter>
      </>
    </DialogContent>
  )
}

function Field({
  label,
  required,
  children
}: {
  label: string
  required?: boolean
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 py-1.5">
      <div className="py-1.5 text-aux text-ink-fg-2">
        {label}
        {required ? <span className="ml-0.5 text-fail">*</span> : null}
      </div>
      {/* 行里只有一段分段选择时，不能被撑到整行高。 */}
      <div className="flex min-w-0 flex-col items-start justify-center [&>:not(.seg)]:w-full">
        {children}
      </div>
    </div>
  )
}

/** 预览里的一行。 */
function Item({
  label,
  action,
  children
}: {
  label: string
  action?: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 border-b border-[var(--hairline)] py-2 text-aux last:border-b-0">
      <dt className="text-ink-fg-2">{label}</dt>
      <dd className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1 whitespace-pre-wrap break-words text-ink-fg">{children}</div>
        {action ? <span className="-my-1 shrink-0">{action}</span> : null}
      </dd>
    </div>
  )
}

/** 缩略图行。撤掉某张 = 调用方把它从数组里去掉 → payload 真的少一张。 */
function ImageStrip({
  images,
  onRemove,
  removeLabel,
  className
}: {
  images: FeedbackImage[]
  onRemove: (index: number) => void
  removeLabel: string
  className?: string
}): React.ReactElement {
  return (
    <div className={cn('flex flex-wrap gap-3', className)}>
      {images.map((img, i) => (
        <div key={`${img.name}-${i}`} className="relative">
          <img
            src={`data:${img.type};base64,${img.dataBase64}`}
            alt={img.name}
            className="h-20 rounded-[var(--r-ctl)] border border-[var(--hairline)]"
          />
          <button
            type="button"
            aria-label={`${removeLabel} ${img.name}`}
            onClick={() => onRemove(i)}
            className="absolute -right-2 -top-2 grid size-5 place-items-center rounded-full border border-ink-border bg-ink-2 text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <X size={12} strokeWidth={2} />
          </button>
        </div>
      ))}
    </div>
  )
}

/** 🔴 失败必须明说「没发出去」，并给一个「打开表单页手动提交」的出口。 */
function Failure({
  text,
  onOpenForm
}: {
  text: string
  onOpenForm: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      role="alert"
      className="flex items-center gap-1.5 border-t border-[var(--hairline)] py-2 text-aux text-fail"
    >
      <CircleAlert size={14} className="shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 break-words">
        {t('feedback.dialog.notSent', { error: text })}
      </span>
      <Button variant="secondary" size="sm" onClick={onOpenForm} className="shrink-0">
        {t('feedback.dialog.openForm')}
        <ExternalLinkIcon size={14} />
      </Button>
    </div>
  )
}
