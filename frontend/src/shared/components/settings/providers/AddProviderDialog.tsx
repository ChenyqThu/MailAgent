import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { Eye, EyeOff, PlugIcon, Check } from '@shared/components/icons'
import { ProviderBrandIcon } from '@shared/components/icons/providers'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import {
  LLM_PROVIDER_HIDE_SCOPE,
  LLM_SECRET_CLEAR_SCOPE,
  createLlmProvider,
  llmModelHideScope,
  probeLlmProviderDraft,
  refreshLlmProviderModels,
  testLlmProvider,
  type LlmProviderProtocol,
  type LlmProviderTestResult
} from '@shared/hooks/useLlmProviders'
import { cn } from '@shared/lib/cn'
import { commitDeferredFor, useDeferredHidden } from '@shared/lib/deferredCommit'
import { errorKindOf } from '@shared/lib/describeError'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { ProviderErrorNote } from './ProviderError'
import type { ProviderTestOutcome } from './providerErrorText'
import {
  PROVIDER_TEMPLATES,
  suggestProviderSlug,
  type ProviderTemplate,
  type ProviderTemplateCategory
} from './templates'

type CategoryTab = 'all' | ProviderTemplateCategory

const CATEGORY_TABS: readonly CategoryTab[] = ['all', 'popular', 'cn', 'global', 'local', 'custom']
const PROTOCOLS: readonly LlmProviderProtocol[] = [
  'anthropic',
  'openai',
  'openai-compatible',
  'google',
  'deepseek',
  'openrouter'
]

/** 创建后自动做的两件事的结果，在随后打开的配置弹窗里显示。 */
export interface CreatedProviderOutcome {
  /** 没能拉取模型列表的原因；拉取成功为 null。 */
  fetchError: unknown
  test: ProviderTestOutcome
}

async function runTest(test: Promise<LlmProviderTestResult>): Promise<ProviderTestOutcome> {
  try {
    const { ok, latencyMs, error } = await test
    return ok ? { ok, latencyMs } : { ok, error }
  } catch (error) {
    return { ok: false, error }
  }
}

export function AddProviderDialog({
  open,
  onOpenChange,
  existingIds,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  existingIds: readonly string[]
  onCreated: (providerId: string, outcome: CreatedProviderOutcome) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const qc = useQueryClient()

  const [category, setCategory] = React.useState<CategoryTab>('all')
  const [templateKey, setTemplateKey] = React.useState<string>(PROVIDER_TEMPLATES[0].key)
  const template: ProviderTemplate =
    PROVIDER_TEMPLATES.find((p) => p.key === templateKey) ?? PROVIDER_TEMPLATES[0]

  const [id, setId] = React.useState<string>(() =>
    suggestProviderSlug(PROVIDER_TEMPLATES[0].key, existingIds)
  )
  const [protocol, setProtocol] = React.useState<LlmProviderProtocol>(
    PROVIDER_TEMPLATES[0].protocol
  )
  const [displayName, setDisplayName] = React.useState<string>(PROVIDER_TEMPLATES[0].displayName)
  const [baseUrl, setBaseUrl] = React.useState<string>(PROVIDER_TEMPLATES[0].baseUrl)
  const [apiKey, setApiKey] = React.useState('')
  const [showKey, setShowKey] = React.useState(false)
  const [showAdvanced, setShowAdvanced] = React.useState(false)
  const [probing, setProbing] = React.useState(false)
  const [probeResult, setProbeResult] = React.useState<ProviderTestOutcome | null>(null)
  // 连接设置一改，正在跑的那次测试结果也不再作数。
  const probeSeq = React.useRef(0)
  const resetProbe = (): void => {
    probeSeq.current += 1
    setProbeResult(null)
    setProbing(false)
  }
  const idHintId = React.useId()
  // 每次打开都从默认模板重新开始，ID 按最新的服务商列表重新建议（上次的可能已经被建掉了）。
  const [wasOpen, setWasOpen] = React.useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      const first = PROVIDER_TEMPLATES[0]
      setCategory('all')
      setTemplateKey(first.key)
      setProtocol(first.protocol)
      setDisplayName(first.displayName)
      setBaseUrl(first.baseUrl)
      setId(suggestProviderSlug(first.key, existingIds))
      setApiKey('')
      setShowKey(false)
      setShowAdvanced(false)
      setProbeResult(null)
      setProbing(false)
    }
  }
  // 关掉时还没回来的那次测试，结果不能落到下次打开的表单上。
  React.useEffect(() => {
    if (!open) probeSeq.current += 1
  }, [open])
  // 列表还没刷新到、却已被后台占用的 ID（创建时回 E_CONFLICT）。
  const [conflictIds, setConflictIds] = React.useState<readonly string[]>([])
  const [submitting, setSubmitting] = React.useState(false)
  const clearing = useDeferredHidden(LLM_SECRET_CLEAR_SCOPE)
  const deletingModels = useDeferredHidden(llmModelHideScope(id))

  const visibleTemplates = React.useMemo(
    () =>
      category === 'all'
        ? PROVIDER_TEMPLATES
        : PROVIDER_TEMPLATES.filter((p) => p.category === category),
    [category]
  )

  const templateLabel = (p: ProviderTemplate): string => {
    if (p.custom) return t(`settings.providers.template.${p.key}`)
    if (p.key === 'ollama' || p.key === 'lmstudio' || p.key === 'opencode') {
      return t(`settings.providers.template.${p.key}`, { defaultValue: p.displayName })
    }
    return p.displayName
  }

  function applyTemplate(next: ProviderTemplate): void {
    setTemplateKey(next.key)
    setProtocol(next.protocol)
    setDisplayName(next.custom ? '' : templateLabel(next))
    setBaseUrl(next.baseUrl)
    setId(suggestProviderSlug(next.custom ? 'custom-gw' : next.key, existingIds))
    resetProbe()
    if (next.custom) setShowAdvanced(true)
  }

  const idValid = /^[a-z][a-z0-9_-]{0,40}$/.test(id)
  const idTaken = existingIds.includes(id) || conflictIds.includes(id)
  const idError = !idValid
    ? t('settings.providers.add.idInvalid')
    : idTaken
      ? t('settings.providers.add.idTaken')
      : null
  const baseUrlOk = !template.baseUrlRequired || baseUrl.trim().length > 0
  const canProbe = baseUrlOk && !probing && !submitting
  const canSubmit = idError === null && baseUrlOk && !submitting

  async function handleProbe(): Promise<void> {
    const seq = ++probeSeq.current
    setProbing(true)
    setProbeResult(null)
    const result = await runTest(
      probeLlmProviderDraft({
        protocol,
        baseUrl: baseUrl.trim(),
        ...(apiKey.length > 0 ? { apiKey } : {})
      })
    )
    if (seq !== probeSeq.current) return
    setProbeResult(result)
    setProbing(false)
  }

  async function handleSubmit(): Promise<void> {
    if (!canSubmit) return
    setSubmitting(true)
    const name = displayName.trim() || id
    try {
      // 刚删掉的同名服务商还在撤销窗口里：先真正删掉，再建新的。它名下还没提交的清除和模型
      // 删除也要先提交，不然到期时会落到新建的这个上面。
      for (const clearId of clearing) {
        if (clearId.startsWith(`${id}/`)) await commitDeferredFor(LLM_SECRET_CLEAR_SCOPE, clearId)
      }
      for (const modelId of deletingModels) await commitDeferredFor(llmModelHideScope(id), modelId)
      await commitDeferredFor(LLM_PROVIDER_HIDE_SCOPE, id)
      await createLlmProvider({
        id,
        protocol,
        displayName: name,
        baseUrl: baseUrl.trim(),
        ...(apiKey.length > 0 ? { apiKey } : {})
      })
      // 上游拉取失败时接口照样返回 200，原因在 `error` 字段里。
      const [fetched, test] = await Promise.all([
        refreshLlmProviderModels(id).catch((error: unknown) => ({ models: [], error })),
        runTest(testLlmProvider(id))
      ])
      await qc.invalidateQueries({ queryKey: qk.llm.providers() })
      await qc.invalidateQueries({ queryKey: qk.llm.providerModels(id) })
      await qc.invalidateQueries({ queryKey: qk.chat.config('enabledModels') })
      toastSuccess(
        fetched.error
          ? t('settings.providers.added', { name })
          : t('settings.providers.addedWithModels', { name, count: fetched.models.length })
      )
      setApiKey('')
      setProbeResult(null)
      onCreated(id, { fetchError: fetched.error, test })
      onOpenChange(false)
    } catch (error) {
      if (errorKindOf(error) === 'conflict') {
        setConflictIds((ids) => [...ids, id])
        setShowAdvanced(true)
      } else {
        toastFailure({ title: t('settings.providers.addFailed', { name }), error, t })
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // 填过的 Key、改过的名称或地址，点外面不丢。
        dismiss={{
          dirty:
            submitting ||
            apiKey.trim() !== '' ||
            ![template.displayName, template.custom ? '' : templateLabel(template)].includes(
              displayName
            ) ||
            baseUrl !== template.baseUrl
        }}
        className="max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{t('settings.providers.addTitle')}</DialogTitle>
          <DialogDescription>{t('settings.providers.add.desc')}</DialogDescription>
        </DialogHeader>

        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            void handleSubmit()
          }}
        >
          {/* 外层 div 让分段条按内容收窄，不被表单的网格拉满。 */}
          <div>
            <div className="seg flex-wrap">
              {CATEGORY_TABS.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={category === cat}
                  onClick={() => setCategory(cat)}
                  className={cn(
                    'h-7 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                    category === cat && 'on'
                  )}
                >
                  {t(`settings.providers.categories.${cat}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="scrollbar-thin grid max-h-[180px] grid-cols-2 gap-1.5 overflow-y-auto rounded-[var(--r-card)] bg-[var(--surface-card)] p-1.5 sm:grid-cols-3">
            {visibleTemplates.map((tpl) => {
              const active = tpl.key === templateKey
              return (
                <button
                  key={tpl.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => applyTemplate(tpl)}
                  className={cn(
                    'flex items-center gap-2 rounded-[var(--r-ctl)] px-2.5 py-2 text-left transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                    active ? 'bg-ink-fg/10 text-ink-fg' : 'text-ink-fg-1 hover:bg-ink-fg/[0.06]'
                  )}
                >
                  <ProviderBrandIcon
                    providerId={tpl.key}
                    protocol={tpl.protocol}
                    variant="color"
                    className="size-4 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-aux">{templateLabel(tpl)}</div>
                    <div className="truncate font-mono text-meta text-ink-fg-2">{tpl.protocol}</div>
                  </div>
                </button>
              )
            })}
          </div>

          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-3">
              <span className="w-[96px] shrink-0 text-aux text-ink-fg-1">
                {t('settings.providers.displayName')}
              </span>
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={templateLabel(template)}
                className="h-8 flex-1"
                aria-label={t('settings.providers.displayName')}
              />
            </div>

            <div className="flex items-center gap-3">
              <span className="w-[96px] shrink-0 text-aux text-ink-fg-1">
                {t('settings.providers.baseUrl')}
              </span>
              <Input
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value)
                  resetProbe()
                }}
                placeholder={
                  template.baseUrlRequired
                    ? t('settings.providers.add.baseUrlRequired')
                    : t('settings.providers.baseUrlPlaceholder')
                }
                className="h-8 flex-1 font-mono"
                aria-label={t('settings.providers.baseUrl')}
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-3">
                <span className="w-[96px] shrink-0 text-aux text-ink-fg-1">
                  {t('settings.providers.apiKey.label')}
                </span>
                <div className="relative flex-1">
                  <Input
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value)
                      resetProbe()
                    }}
                    placeholder={t('settings.providers.apiKey.unset')}
                    className="h-8 pr-8"
                    aria-label={t('settings.providers.apiKey.label')}
                  />
                  <HoverTip
                    asChild
                    text={
                      showKey
                        ? t('settings.providers.apiKey.hideAria')
                        : t('settings.providers.apiKey.showAria')
                    }
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowKey((v) => !v)}
                      aria-label={
                        showKey
                          ? t('settings.providers.apiKey.hideAria')
                          : t('settings.providers.apiKey.showAria')
                      }
                      className="absolute inset-y-0 right-1 my-auto size-6 px-0 text-ink-fg-2"
                    >
                      {showKey ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                    </Button>
                  </HoverTip>
                </div>
              </div>
              {template.keyOptional && (
                <span className="pl-[108px] text-aux text-ink-fg-2">
                  {t('settings.providers.add.keyOptionalHint')}
                </span>
              )}
            </div>

            <div>
              <button
                type="button"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex min-h-6 items-center gap-1 rounded-[var(--r-ctl)] text-aux text-ink-fg-2 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              >
                <CollapseChevron expanded={showAdvanced} size={14} />
                {t('settings.providers.add.advancedToggle')}
                <span className="ml-1 font-mono text-meta text-ink-fg-2">({id || '…'})</span>
              </button>

              {showAdvanced && (
                <div className="mt-2 flex flex-col gap-2 rounded-[var(--r-card)] bg-[var(--surface-card)] p-2.5">
                  <div className="flex items-center gap-3">
                    <span className="w-[84px] shrink-0 text-aux text-ink-fg-1">
                      {t('settings.providers.add.id')}
                    </span>
                    <Input
                      value={id}
                      onChange={(e) => setId(e.target.value)}
                      placeholder={t('settings.providers.add.idPlaceholder')}
                      className="h-7 flex-1 font-mono"
                      aria-label={t('settings.providers.add.id')}
                    />
                    {id.length > 0 && idError !== null && (
                      <span role="alert" className="text-aux text-fail">
                        {idError}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="w-[84px] shrink-0 text-aux text-ink-fg-1">
                      {t('settings.providers.add.protocol')}
                    </span>
                    <Select
                      value={protocol}
                      onValueChange={(v) => {
                        setProtocol(v as LlmProviderProtocol)
                        resetProbe()
                      }}
                    >
                      <SelectTrigger className="h-7 flex-1 font-mono">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PROTOCOLS.map((p) => (
                          <SelectItem key={p} value={p} className="font-mono">
                            {p}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>
          </div>

          {probeResult && !probeResult.ok && (
            <ProviderErrorNote error={probeResult.error} known={[apiKey]} />
          )}

          <DialogFooter className="items-center justify-between sm:justify-between">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!canProbe}
                pending={probing}
                pendingLabel={t('settings.providers.add.probing')}
                onClick={() => void handleProbe()}
              >
                <PlugIcon size={14} />
                {t('settings.providers.add.probe')}
              </Button>
              {probeResult?.ok && (
                <StatusText icon={<Check />}>
                  {t('settings.providers.add.probeOk', { ms: probeResult.latencyMs })}
                </StatusText>
              )}
            </div>

            <div className="flex items-center gap-2">
              {idError !== null && !showAdvanced && (
                <span id={idHintId} className="max-w-[260px] text-aux text-fail">
                  {idError}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={submitting}
                onClick={() => onOpenChange(false)}
              >
                {t('settings.providers.add.cancel')}
              </Button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={!canSubmit}
                pending={submitting}
                aria-describedby={idError !== null && !showAdvanced ? idHintId : undefined}
              >
                {t('settings.providers.add.submit')}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
