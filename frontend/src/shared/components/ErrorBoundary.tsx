// React 19 still uses class-based error boundaries — no hook equivalent. We
// keep this minimal: catch render-tree errors so the user sees a recovery page
// instead of a blank window. Prop-less usage renders `CrashFallback`: localized
// copy, retry / reload / copy-details actions, raw stack folded in <details>.
//
// fe-review P2-9 — optional panel-level recovery. `fallback` (render-prop)
// hands a host the caught error plus a `reset` handle for in-place recovery:
// React unmounted the crashed subtree when the boundary caught, so clearing
// the error re-renders `children` as a fresh mount (no remount-key machinery
// needed). `resetKeys` auto-clears a held error when the content identity
// under the boundary changes (e.g. the active chat session switches), so a
// crashed session's error screen never blocks a healthy one.

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, RotateCcw } from 'lucide-react'

import { EmptyState } from '@shared/components/feedback/EmptyState'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'

export interface ErrorBoundaryFallbackCtx {
  error: Error
  reset: () => void
}

interface Props {
  children: ReactNode
  /** Console attribution when several boundaries are live ([ErrorBoundary:chat-panel]). */
  label?: string
  /** Recovery UI rendered instead of the default `CrashFallback`. */
  fallback?: (ctx: ErrorBoundaryFallbackCtx) => ReactNode
  /** While an error is held, a change in any of these values resets it. */
  resetKeys?: readonly unknown[]
}

interface State {
  error: Error | null
  info: ErrorInfo | null
}

/** 崩溃恢复页：根边界与路由的 defaultErrorComponent 共用。堆栈只放进默认折叠的详情和
 *  「复制错误详情」，正文只说人话。 */
export function CrashFallback({
  scope,
  error,
  componentStack,
  onRetry
}: {
  /** route：只换掉了内容槽，导轨和标签条还能用；app：整个窗口都被换掉了。 */
  scope: 'route' | 'app'
  error: Error
  componentStack?: string | null
  onRetry: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const details = [
    error.message,
    error.stack ?? '',
    componentStack ? `Component stack:${componentStack}` : ''
  ]
    .filter((part) => part !== '')
    .join('\n\n')
  return (
    <div className="flex h-full min-w-0 w-full flex-1 flex-col overflow-auto">
      <EmptyState
        fill
        icon={<AlertCircle size={22} strokeWidth={1.75} className="text-coral" />}
        title={t('errorBoundary.title')}
        hint={t(scope === 'route' ? 'errorBoundary.hint' : 'errorBoundary.appHint')}
        action={
          <div className="flex flex-col items-center gap-3">
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <Button size="sm" onClick={onRetry}>
                <RotateCcw strokeWidth={2} />
                {t('common.retry')}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
                {t('errorBoundary.reload')}
              </Button>
              <CopyDetailsButton details={details} label={t('errorBoundary.copy')} />
            </div>
            <details className="w-[min(560px,80vw)] text-left">
              <summary className="cursor-pointer text-aux text-ink-fg-3">
                {t('errorBoundary.details')}
              </summary>
              <pre className="mt-2 max-h-[240px] overflow-auto whitespace-pre-wrap break-all rounded border border-ink-border-soft bg-ink-1 p-3 font-mono text-meta text-ink-fg-2">
                {details}
              </pre>
            </details>
          </div>
        }
      />
    </div>
  )
}

function resetKeysChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (prev === next) return false
  if (!prev || !next || prev.length !== next.length) return true
  return prev.some((value, i) => !Object.is(value, next[i]))
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Surface to main-process stdout via console.error (forwarded by
    // main/index.ts console-message hook). Keep raw stack so we can copy-paste.
    const tag = this.props.label ? `[ErrorBoundary:${this.props.label}]` : '[ErrorBoundary]'
    console.error(tag, error, info.componentStack)
    this.setState({ info })
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.error !== null && resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.reset()
    }
  }

  reset = (): void => {
    this.setState({ error: null, info: null })
  }

  render(): ReactNode {
    const { error } = this.state
    if (error === null) return this.props.children
    if (this.props.fallback) return this.props.fallback({ error, reset: this.reset })
    return (
      <CrashFallback
        scope="app"
        error={error}
        componentStack={this.state.info?.componentStack}
        onRetry={this.reset}
      />
    )
  }
}
