import { AlertTriangle, Check, Loader2, Sparkles, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MatterRun, MatterUpdateSummary } from '@shared/api/types/matter'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { useEnterAnimation } from '@shared/hooks/useEnterAnimation'
import { runErrorText } from '@shared/lib/runErrorText'

export function RunOverlay({ run, update, onReview, onClose }: { run: MatterRun; update?: MatterUpdateSummary; onReview(updateId: number): void; onClose(): void }): React.ReactElement {
  const { t } = useTranslation(); const [elapsed, setElapsed] = useState(0)
  // G-32 —— 右下角浮层 popIn（无遮罩）。只做进场：调用方 `{overlayRun ? <RunOverlay …/> : null}`
  // 硬挂载，run 与挂载条件同生共死。
  const animScopeRef = useEnterAnimation<HTMLElement>({ from: { autoAlpha: 0, y: 12, scale: 0.98 } })
  useEffect(() => { if (run.lifecycle_state !== 'running') return; const timer = window.setInterval(() => setElapsed(Date.now() - (run.started_at ?? Date.now())), 1000); return () => window.clearInterval(timer) }, [run.lifecycle_state, run.started_at])
  useEffect(() => {
    const terminal = !['queued', 'running'].includes(run.lifecycle_state)
    if (!terminal || (update && (run.lifecycle_state === 'ok' || run.lifecycle_state === 'warn'))) return
    const timer = window.setTimeout(onClose, 10_000)
    return () => window.clearTimeout(timer)
  }, [onClose, run.lifecycle_state, update])
  const active = run.lifecycle_state === 'queued' || run.lifecycle_state === 'running'
  return <aside ref={animScopeRef} className="fixed bottom-5 right-5 z-40 w-[340px] rounded-[var(--r-card)] border border-[var(--hairline)] bg-ink-2 [box-shadow:var(--pop-shadow)]"><header className="flex items-center gap-2 border-b border-[var(--hairline)] px-4 py-3"><span className="relative flex size-2"><span className={active ? 'absolute inline-flex size-full animate-ping rounded-full bg-ai opacity-70' : ''}/><span className="relative inline-flex size-2 rounded-full bg-ai"/></span><strong className="text-body">{active ? t('matters.runOverlay.runningTitle', { defaultValue: '跟进运行中' }) : t('matters.runOverlay.doneTitle', { defaultValue: '跟进运行' })}</strong><span className="ml-auto font-mono text-[10px] text-ink-fg-3">{t('matters.runOverlay.capability', { defaultValue: '手动触发 · 观察+建议' })}</span><button type="button" onClick={onClose} aria-label={t('common.close')}><X size={14}/></button></header><div className="p-4"><div className="flex items-start gap-3">{active ? <Loader2 className="animate-spin text-ai" size={18}/> : run.lifecycle_state === 'fail' ? <AlertTriangle className="text-fail" size={18}/> : <Check className="text-ok" size={18}/>}<div><p className="text-body font-medium">{run.lifecycle_state === 'queued' ? t('matters.runs.queued', { defaultValue: '排队中' }) : run.lifecycle_state === 'running' ? t('matters.runs.running', { defaultValue: '读取与比对变化中' }) : run.lifecycle_state === 'ok' ? t('matters.runOverlay.proposal', { count: update?.change_count ?? 0, defaultValue: `已产出提案 · ${update?.change_count ?? 0} 项变化` }) : run.lifecycle_state === 'warn' ? t('matters.runOverlay.warn', { defaultValue: '已产出提案 · 部分降级' }) : run.lifecycle_state === 'noop' ? t('matters.runs.noChanges', { defaultValue: '没有发现变化' }) : run.lifecycle_state === 'canceled' ? t('matters.runs.canceled', { defaultValue: '已取消' }) : typeof run.error?.code === 'string' ? runErrorText(run.error.code, t) : t('matters.runOverlay.failed', { defaultValue: '运行失败' })}</p>{run.lifecycle_state === 'running' ? <p className="mt-1 font-mono text-meta text-ink-fg-3">{Math.floor(elapsed / 1000)}s</p> : null}{run.lifecycle_state === 'fail' && typeof run.error?.message === 'string' ? <div className="mt-1"><CopyDetailsButton details={run.error.message} /></div> : null}</div></div>{update && (run.lifecycle_state === 'ok' || run.lifecycle_state === 'warn') ? <button type="button" onClick={() => onReview(update.id)} className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-[var(--r-ctl)] bg-ai px-3 py-2 text-body font-medium text-accent-fg"><Sparkles size={13}/>{t('matters.runOverlay.review', { defaultValue: '审阅' })}</button> : null}</div></aside>
}
