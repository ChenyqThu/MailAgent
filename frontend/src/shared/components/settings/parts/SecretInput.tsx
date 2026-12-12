// 密钥输入框：只写不读（渲染层拿不到已保存的明文），带「清除」和「显示」。
// EnvField（只写 .env）和 EnvSecretField（.env 加钥匙串）共用。
//
// 清除走延迟提交：点了先显示「未设置」，8 秒后才真正清掉；离开这一页立即提交。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, EyeOff, Undo2, X } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { cn } from '@shared/lib/cn'
import {
  commitDeferredFor,
  deferCommit,
  useDeferredHidden,
  type DeferredCommitHandle
} from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'

import { envErrorDetail, SECRET_CLEAR_SCOPE } from './envWrite'
import { FieldError } from './FieldError'
import type { SaveStatus } from './saveStatus'

// 点这两个按钮时焦点留在输入框，不然会先触发失焦保存：「显示」看不到内容，「清除」会先把只填了
// 一半的密钥存进去。
const keepInputFocus = (e: React.MouseEvent): void => e.preventDefault()

const ICON_BUTTON = cn(
  'inline-flex h-7 w-7 items-center justify-center rounded-md',
  'text-ink-fg-2 hover:bg-ink-3 hover:text-ink-fg',
  'transition-colors duration-fast ease-standard',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
  'disabled:opacity-40 disabled:pointer-events-none'
)

interface SecretInputProps {
  id: string
  /** 这个密钥的 .env 键名，用来认出它还没提交的清除。 */
  secretKey: string
  /** 字段名，用在按钮和提示里。 */
  name: string
  hasStored: boolean
  placeholder?: string
  disabled?: boolean
  /** 不合法时返回说明，不保存。 */
  validate?: (value: string) => string | null
  /** 写入新值，失败抛错。 */
  save: (value: string) => Promise<void>
  /** 清掉已保存的值，失败抛错。 */
  clear: () => Promise<void>
  onStatus: (status: SaveStatus) => void
}

export function SecretInput({
  id,
  secretKey,
  name,
  hasStored,
  placeholder,
  disabled = false,
  validate,
  save,
  clear,
  onStatus
}: SecretInputProps): React.ReactElement {
  const { t } = useTranslation()
  const [local, setLocal] = React.useState('')
  const [revealed, setRevealed] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const clearing = useDeferredHidden(SECRET_CLEAR_SCOPE).has(secretKey)
  const clearHandle = React.useRef<DeferredCommitHandle | null>(null)
  React.useEffect(() => () => void commitDeferredFor(SECRET_CLEAR_SCOPE, secretKey), [secretKey])

  function reset(): void {
    setLocal('')
    setRevealed(false)
    setError(null)
  }

  async function commit(value: string): Promise<void> {
    // 失焦时没填东西不算清空，清空只能用清除按钮。
    if (submitting || value === '') return
    const invalid = validate?.(value) ?? null
    setError(invalid)
    if (invalid !== null) return
    // 明文交出去就立刻从界面状态里抹掉。
    reset()
    setSubmitting(true)
    onStatus('saving')
    try {
      // 先让还没提交的清除落地，不然它到期时会把新密钥一起清掉。
      await commitDeferredFor(SECRET_CLEAR_SCOPE, secretKey)
      await save(value)
      onStatus('saved')
    } catch (err) {
      onStatus('failed')
      toastFailure({
        title: t('settings.envField.saveFailed', { label: name }),
        error: err,
        t,
        detail: envErrorDetail(err, t)
      })
    } finally {
      setSubmitting(false)
    }
  }

  function toggleClear(): void {
    if (clearing) {
      clearHandle.current?.undo()
      return
    }
    reset()
    onStatus('idle')
    clearHandle.current = deferCommit({
      title: t('settings.envField.cleared', { label: name }),
      hide: { scope: SECRET_CLEAR_SCOPE, ids: [secretKey] },
      commit: clear,
      onError: (err) =>
        toastFailure({
          title: t('settings.envField.clearFailed', { label: name }),
          error: err,
          t,
          detail: envErrorDetail(err, t)
        })
    })
  }

  const showClear = hasStored && !disabled
  const clearLabel = t(clearing ? 'settings.envField.undoClear' : 'settings.envField.clear', {
    label: name
  })
  const errorId = `${id}-error`

  return (
    <div className="w-[260px]">
      <div
        className="relative"
        onBlur={(e) => {
          // 用 Tab 移到「显示」「清除」按钮不算离开，焦点离开整组时才保存。
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          void commit(local)
        }}
      >
        <Input
          id={id}
          type={revealed ? 'text' : 'password'}
          value={local}
          onChange={(e) => {
            setLocal(e.target.value)
            setError(null)
            onStatus('idle')
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              void commit(e.currentTarget.value)
            } else if (e.key === 'Escape' && local !== '') {
              e.preventDefault()
              reset()
            }
          }}
          placeholder={
            hasStored && !clearing
              ? t('settings.envField.secretSet')
              : (placeholder ?? t('settings.envField.secretUnset'))
          }
          disabled={disabled}
          readOnly={submitting}
          className={showClear ? 'pr-16' : 'pr-9'}
          aria-invalid={error !== null}
          aria-describedby={error !== null ? errorId : undefined}
        />
        {showClear && (
          <HoverTip text={clearLabel} portal className="absolute right-9 top-1/2 -translate-y-1/2">
            <button
              type="button"
              onMouseDown={keepInputFocus}
              onClick={toggleClear}
              disabled={submitting}
              aria-label={clearLabel}
              className={ICON_BUTTON}
            >
              {clearing ? <Undo2 className="size-4" /> : <X className="size-4" />}
            </button>
          </HoverTip>
        )}
        <button
          type="button"
          onMouseDown={keepInputFocus}
          onClick={() => setRevealed((v) => !v)}
          disabled={local.length === 0}
          aria-label={revealed ? t('settings.envField.hide') : t('settings.envField.reveal')}
          className={cn(ICON_BUTTON, 'absolute right-1 top-1/2 -translate-y-1/2')}
        >
          <span className="icon-swap">
            <span className="icon-swap-item" data-active={revealed ? 'true' : 'false'}>
              <EyeOff className="size-4" />
            </span>
            <span className="icon-swap-item" data-active={revealed ? 'false' : 'true'}>
              <Eye className="size-4" />
            </span>
          </span>
        </button>
      </div>
      <FieldError id={errorId} message={error} />
    </div>
  )
}
