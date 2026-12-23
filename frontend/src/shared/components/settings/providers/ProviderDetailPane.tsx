import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import {
  Check,
  Eye,
  EyeOff,
  PlugIcon,
  PlusIcon,
  Trash2,
  X
} from '@shared/components/icons'
import { ProviderBrandIcon } from '@shared/components/icons/providers'
import { PROVIDER_ICON_PRESETS } from '@shared/components/providers/modelSelect.lib'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { Switch } from '@shared/components/ui/switch'
import {
  LLM_SECRET_CLEAR_SCOPE,
  isLocalNoKeyProvider,
  llmSecretClearId,
  refreshLlmProviderModels,
  testLlmProvider,
  updateLlmProvider,
  useLlmProviderModels,
  type LlmProviderSummary,
  type LlmSecretField
} from '@shared/hooks/useLlmProviders'
import { cn } from '@shared/lib/cn'
import { commitDeferredFor, useDeferredHidden } from '@shared/lib/deferredCommit'
import { isOpencodeBaseUrl } from '@shared/lib/opencodeSession'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'
import type { CreatedProviderOutcome } from './AddProviderDialog'
import { ProviderErrorNote } from './ProviderError'
import { providerErrorText, type ProviderTestOutcome } from './providerErrorText'
import { ProviderModelsPanel } from './ProviderModelsPanel'
import type { ProviderActions } from './useProviderActions'

// 点「清除」时焦点留在输入框，不然会先触发失焦保存，把只填了一半的密钥存进去。
const keepInputFocus = (e: React.MouseEvent): void => e.preventDefault()

function FieldRow({
  label,
  children
}: {
  label: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <span className="shrink-0 pt-1 text-aux text-ink-fg-1 sm:w-[110px]">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** 增量式 Header 编辑器：底层走 PATCH headerPatch，增删改单键绝不动未改动的高敏 Header。 */
function IncrementalHeadersEditor({
  headerNames,
  readOnly,
  busy,
  onPatch,
  onRemove
}: {
  headerNames: readonly string[]
  readOnly: boolean
  /** 保存中：输入框只读、动作不重复提交，但这一行留在原处，焦点不丢。 */
  busy: boolean
  onPatch: (patch: Record<string, string>) => Promise<boolean>
  onRemove: (name: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [draftValues, setDraftValues] = React.useState<Record<string, string>>({})
  const [newKey, setNewKey] = React.useState('')
  const [newValue, setNewValue] = React.useState('')
  const [saveStatus, setSaveStatus] = useSaveStatus()

  async function saveExisting(name: string): Promise<void> {
    const val = draftValues[name] ?? ''
    if (!val || busy) return
    setSaveStatus('saving')
    const ok = await onPatch({ [name]: val })
    setSaveStatus(ok ? 'saved' : 'failed')
    if (ok) {
      setDraftValues((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
    }
  }

  async function addNewHeader(): Promise<void> {
    const k = newKey.trim()
    if (!k || !newValue || busy) return
    setSaveStatus('saving')
    const ok = await onPatch({ [k]: newValue })
    setSaveStatus(ok ? 'saved' : 'failed')
    if (ok) {
      setNewKey('')
      setNewValue('')
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex items-center gap-2 text-aux text-ink-fg-2">
        <span className="min-w-0 flex-1">{t('settings.providers.headers.incrementalHint')}</span>
        <SavedIndicator status={saveStatus} />
      </p>
      {headerNames.map((name) => {
        const val = draftValues[name] ?? ''
        return (
          <div key={name} className="flex items-center gap-1.5">
            <span className="w-[140px] shrink-0 truncate font-mono text-aux text-ink-fg-2">
              {name}
            </span>
            <Input
              type="password"
              disabled={readOnly}
              readOnly={busy}
              value={val}
              placeholder={t('settings.providers.headers.setPlaceholder')}
              onChange={(e) => setDraftValues((prev) => ({ ...prev, [name]: e.target.value }))}
              className="h-7 flex-1 font-mono text-aux"
              aria-label={name}
            />
            {!readOnly && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={val.length === 0}
                  onClick={() => void saveExisting(name)}
                >
                  {t('settings.providers.headers.update')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onRemove(name)}
                  aria-label={t('settings.providers.headers.deleteAria', { name })}
                  className="size-7 px-0 text-ink-fg-2 hover:text-fail"
                >
                  <X aria-hidden />
                </Button>
              </>
            )}
          </div>
        )
      })}
      {!readOnly && (
        <div className="flex items-center gap-1.5 pt-0.5">
          <Input
            value={newKey}
            readOnly={busy}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder={t('settings.providers.headers.keyPlaceholder')}
            aria-label={t('settings.providers.headers.keyPlaceholder')}
            className="h-7 w-[140px] shrink-0 font-mono text-aux"
          />
          <Input
            type="password"
            value={newValue}
            readOnly={busy}
            onChange={(e) => setNewValue(e.target.value)}
            placeholder={t('settings.providers.headers.valuePlaceholder')}
            aria-label={t('settings.providers.headers.valuePlaceholder')}
            className="h-7 flex-1 font-mono text-aux"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={newKey.trim().length === 0 || newValue.length === 0}
            onClick={() => void addNewHeader()}
          >
            <PlusIcon size={14} />
            {t('settings.providers.headers.add')}
          </Button>
        </div>
      )}
    </div>
  )
}

type PaneTab = 'models' | 'connection'

export function ProviderDetailPane({
  provider,
  readOnly,
  actions,
  usedBy,
  created,
  onClose,
  onOpenPrivacyRules
}: {
  provider: LlmProviderSummary
  readOnly: boolean
  actions: ProviderActions
  /** 正在用它的功能，没有则为 null。 */
  usedBy: string | null
  /** 刚刚创建的服务商：自动拉取模型和测试连接的结果。 */
  created: CreatedProviderOutcome | null
  onClose: () => void
  onOpenPrivacyRules: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { models, isLoading: modelsLoading } = useLlmProviderModels(provider.id, true)

  const [busy, setBusy] = React.useState(false)
  const [keySaveStatus, setKeySaveStatus] = useSaveStatus()
  const [poolSaveStatus, setPoolSaveStatus] = useSaveStatus()
  const [testing, setTesting] = React.useState(false)
  const [testResult, setTestResult] = React.useState<ProviderTestOutcome | null>(
    created?.test ?? null
  )
  const [createFetchError, setCreateFetchError] = React.useState<unknown>(created?.fetchError)
  const [refetching, setRefetching] = React.useState(false)
  const [selectedTestModel, setSelectedTestModel] = React.useState<string>('__auto__')

  const [nameDraft, setNameDraft] = React.useState(provider.displayName)
  const [baseUrlDraft, setBaseUrlDraft] = React.useState(provider.baseUrl)
  const [keyDraft, setKeyDraft] = React.useState('')
  const [showKey, setShowKey] = React.useState(false)

  const [iconOpen, setIconOpen] = React.useState(false)
  const [customIconDraft, setCustomIconDraft] = React.useState(provider.customIcon ?? '')

  const [poolOpen, setPoolOpen] = React.useState((provider.extraKeyLast4s?.length ?? 0) > 0)
  const [extraKeysText, setExtraKeysText] = React.useState('')
  const [headersOpen, setHeadersOpen] = React.useState(provider.headerNames.length > 0)
  const keyReadyOnMount = provider.hasKey || isLocalNoKeyProvider(provider.id)
  const [activeTab, setActiveTab] = React.useState<PaneTab>(() =>
    keyReadyOnMount && (provider.totalModelCount ?? 0) > 0 ? 'models' : 'connection'
  )
  const tabsId = React.useId()
  const clearing = useDeferredHidden(LLM_SECRET_CLEAR_SCOPE)
  const isClearing = [...clearing].some((id) => id.startsWith(`${provider.id}/`))

  const invalidate = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: qk.llm.providers() })
    await qc.invalidateQueries({ queryKey: qk.chat.config('enabledModels') })
  }

  async function patch(patchBody: Parameters<typeof updateLlmProvider>[1]): Promise<boolean> {
    setBusy(true)
    try {
      // 同一个密钥还有清除没提交的话先提交，不然它到期时会把这次写入的值一起清掉。
      const secrets: LlmSecretField[] = [
        ...(patchBody.apiKey !== undefined ? (['apiKey'] as const) : []),
        ...(patchBody.extraApiKeys !== undefined ? (['extraApiKeys'] as const) : []),
        ...Object.keys(patchBody.headerPatch ?? {}).map((name) => `header:${name}` as const)
      ]
      for (const field of secrets) {
        await commitDeferredFor(LLM_SECRET_CLEAR_SCOPE, llmSecretClearId(provider.id, field))
      }
      await updateLlmProvider(provider.id, patchBody)
      await invalidate()
      if (secrets.length > 0 || patchBody.baseUrl !== undefined) setTestResult(null)
      return true
    } catch (error) {
      toastFailure({
        title: t('settings.providers.saveFailed', { name: provider.displayName || provider.id }),
        error,
        t
      })
      return false
    } finally {
      setBusy(false)
    }
  }

  function clearSecret(field: LlmSecretField): void {
    // 屏幕上的结果是用清除前的配置测出来的。
    setTestResult(null)
    actions.clearSecret(provider, field)
  }

  async function submitPrimaryKey(): Promise<void> {
    const trimmed = keyDraft.trim()
    if (!trimmed || busy) return
    setKeySaveStatus('saving')
    const ok = await patch({ apiKey: trimmed })
    setKeySaveStatus(ok ? 'saved' : 'failed')
    if (ok) {
      setKeyDraft('')
      await actions.restoreLocalKey(provider, trimmed)
    }
  }

  async function submitExtraPool(): Promise<void> {
    const keys = extraKeysText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    setPoolSaveStatus('saving')
    const ok = await patch({ extraApiKeys: keys })
    setPoolSaveStatus(ok ? 'saved' : 'failed')
    if (ok) setExtraKeysText('')
  }

  async function handleTest(): Promise<void> {
    if (testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const modelId = selectedTestModel === '__auto__' ? undefined : selectedTestModel
      const { ok, latencyMs, error } = await testLlmProvider(provider.id, modelId)
      setTestResult(ok ? { ok, latencyMs } : { ok, error })
      await qc.invalidateQueries({ queryKey: qk.llm.providers() })
    } catch (error) {
      setTestResult({ ok: false, error })
    } finally {
      setTesting(false)
    }
  }

  async function retryFirstFetch(): Promise<void> {
    setRefetching(true)
    try {
      const { error } = await refreshLlmProviderModels(provider.id)
      setCreateFetchError(error)
      if (error) return
      await qc.invalidateQueries({ queryKey: qk.llm.providerModels(provider.id) })
      await invalidate()
      setActiveTab('models')
    } catch (error) {
      setCreateFetchError(error)
    } finally {
      setRefetching(false)
    }
  }

  const providerName = provider.displayName || provider.id
  useRegisterPaletteCommands(
    'llm-provider',
    [
      {
        id: 'test',
        label: t('palette.commands.testProvider'),
        keywords: ['test connection', '测试连接'],
        icon: PlugIcon,
        enabled: !testing && !readOnly && !isClearing,
        run: () => void handleTest()
      }
    ],
    { title: t('palette.context.provider', { name: providerName }) }
  )

  function handleTabKey(e: React.KeyboardEvent): void {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = activeTab === 'models' ? 'connection' : 'models'
    setActiveTab(next)
    document.getElementById(`${tabsId}-${next}`)?.focus()
  }

  const keyPlaceholder = provider.hasKey
    ? t('settings.providers.apiKey.set', { last4: provider.keyLast4 ?? '····' })
    : t('settings.providers.apiKey.unset')

  const totalKeyCount = provider.keyCount ?? (provider.hasKey ? 1 : 0)
  const modelEnabledCount = modelsLoading
    ? (provider.enabledModelCount ?? 0)
    : models.filter((m) => m.enabled).length
  const modelTotalCount = modelsLoading ? (provider.totalModelCount ?? 0) : models.length

  const showFetchError = Boolean(createFetchError) && modelTotalCount === 0
  // 刚创建时拉取模型和测试连接常常败在同一件事上，同一个原因只说一遍。
  const sameReason = ((): boolean => {
    if (!showFetchError || testResult?.ok !== false) return false
    const fetched = providerErrorText(createFetchError, t)
    const tested = providerErrorText(testResult.error, t)
    return fetched.message === tested.message && !fetched.unknown && !tested.unknown
  })()

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 弹窗顶栏：图标选择器 + 名称/协议 + 快速测试连接 + 启停开关 + 删除 */}
      <div className="shrink-0 border-b border-[var(--hairline)] px-6 py-4 pr-14">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Popover open={iconOpen} onOpenChange={setIconOpen}>
              <HoverTip asChild text={t('settings.providers.iconPicker.buttonAria')}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    disabled={readOnly}
                    aria-label={t('settings.providers.iconPicker.buttonAria')}
                    className="flex size-10 shrink-0 items-center justify-center rounded-[var(--r-ctl)] bg-[var(--surface-card)] transition-colors hover:bg-ink-fg/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:cursor-default"
                  >
                    <ProviderBrandIcon
                      customIcon={provider.customIcon}
                      providerId={provider.id}
                      protocol={provider.protocol}
                      variant="color"
                      className="size-5"
                    />
                  </button>
                </PopoverTrigger>
              </HoverTip>
              <PopoverContent align="start" className="w-[272px] p-3">
                <div className="mb-2 text-aux font-semibold text-ink-fg">
                  {t('settings.providers.iconPicker.title')}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {PROVIDER_ICON_PRESETS.map((slug) => (
                    <HoverTip key={slug} asChild text={slug}>
                      <button
                        type="button"
                        aria-label={slug}
                        onClick={() => {
                          void patch({ customIcon: slug }).then((ok) => {
                            if (ok) {
                              setCustomIconDraft(slug)
                              setIconOpen(false)
                            }
                          })
                        }}
                        className={cn(
                          'flex h-8 w-8 items-center justify-center rounded-[var(--r-ctl)] transition-colors',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                          provider.customIcon === slug ? 'bg-ink-fg/10' : 'hover:bg-ink-fg/[0.06]'
                        )}
                      >
                        <ProviderBrandIcon
                          customIcon={slug}
                          providerId={slug}
                          variant="color"
                          className="size-4"
                        />
                      </button>
                    </HoverTip>
                  ))}
                </div>
                <div className="mt-2.5 flex items-center gap-1.5">
                  <Input
                    value={customIconDraft}
                    onChange={(e) => setCustomIconDraft(e.target.value)}
                    placeholder={t('settings.providers.iconPicker.customPlaceholder')}
                    aria-label={t('settings.providers.iconPicker.customAria')}
                    className="h-7 flex-1 text-aux"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!customIconDraft.trim()}
                    onClick={() => {
                      void patch({ customIcon: customIconDraft.trim() }).then((ok) => {
                        if (ok) setIconOpen(false)
                      })
                    }}
                  >
                    {t('settings.providers.iconPicker.apply')}
                  </Button>
                  {provider.customIcon && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        void patch({ customIcon: null }).then((ok) => {
                          if (ok) {
                            setCustomIconDraft('')
                            setIconOpen(false)
                          }
                        })
                      }}
                    >
                      {t('settings.providers.iconPicker.reset')}
                    </Button>
                  )}
                </div>
              </PopoverContent>
            </Popover>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-lead font-semibold text-ink-fg">
                  {provider.displayName || provider.id}
                </span>
                <Chip className="font-mono">{provider.protocol}</Chip>
                {provider.isDefault && <Chip>{t('settings.providers.defaultBadge')}</Chip>}
                {totalKeyCount > 1 && (
                  <Chip>
                    {t('settings.providers.keyPool.countBadge', { count: totalKeyCount })}
                  </Chip>
                )}
              </div>
              <div className="truncate font-mono text-meta text-ink-fg-2">{provider.id}</div>
              {usedBy && (
                <div className="text-aux text-ink-fg-2">
                  {t('settings.providers.inUseBy', { features: usedBy })}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={readOnly || isClearing}
              pending={testing}
              pendingLabel={t('settings.providers.test.running')}
              onClick={() => void handleTest()}
            >
              <PlugIcon size={14} />
              {t('settings.providers.test.button')}
            </Button>
            <Switch
              checked={provider.enabled}
              disabled={readOnly}
              onCheckedChange={(v: boolean) => actions.toggle(provider, 'enabled', v)}
              aria-label={t('settings.providers.enabledAria', {
                name: provider.displayName || provider.id
              })}
            />
            {!provider.isDefault && !readOnly && (
              <HoverTip text={t('settings.providers.deleteTooltip')} side="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  className="size-7 px-0 text-ink-fg-2 hover:text-fail"
                  onClick={() => {
                    actions.remove(provider)
                    onClose()
                  }}
                  aria-label={t('settings.providers.deleteAria', {
                    name: provider.displayName || provider.id
                  })}
                >
                  <Trash2 aria-hidden />
                </Button>
              </HoverTip>
            )}
          </div>
        </div>

        {isClearing && !readOnly && (
          <p className="mt-2.5 text-aux text-ink-fg-2">{t('settings.providers.test.clearing')}</p>
        )}
        {showFetchError && (
          <ProviderErrorNote
            title={t('settings.providers.add.modelsFetchFailed')}
            error={createFetchError}
            className="mt-2.5"
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                pending={refetching}
                onClick={() => void retryFirstFetch()}
              >
                {t('settings.providers.models.refresh')}
              </Button>
            }
          />
        )}
        {testResult?.ok && (
          <div className="mt-2.5 flex items-center">
            <StatusText icon={<Check />}>
              {t('settings.providers.test.ok', { ms: testResult.latencyMs })}
            </StatusText>
          </div>
        )}
        {testResult && !testResult.ok && !sameReason && (
          <ProviderErrorNote
            title={t('settings.providers.test.failedTitle')}
            error={testResult.error}
            className="mt-2.5"
          />
        )}
      </div>

      {/* 双 Tab 切换：模型列表 vs 连接与安全 */}
      <div className="shrink-0 border-b border-[var(--hairline)] px-6 py-2">
        <div
          role="tablist"
          aria-label={provider.displayName || provider.id}
          onKeyDown={handleTabKey}
          className="seg"
        >
          {(['models', 'connection'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`${tabsId}-${tab}`}
              aria-controls={`${tabsId}-panel`}
              aria-selected={activeTab === tab}
              tabIndex={activeTab === tab ? 0 : -1}
              onClick={() => setActiveTab(tab)}
              className={cn(
                'h-7 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                activeTab === tab && 'on'
              )}
            >
              <span>{t(`settings.providers.modalTabs.${tab}`)}</span>
              {tab === 'models' && modelTotalCount > 0 && (
                <span className="tabular-nums text-ink-fg-2">
                  {`${modelEnabledCount}/${modelTotalCount}`}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* 弹窗滚动内容区 */}
      <div
        role="tabpanel"
        id={`${tabsId}-panel`}
        aria-labelledby={`${tabsId}-${activeTab}`}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-4 scrollbar-thin"
      >
        {activeTab === 'models' ? (
          <ProviderModelsPanel
            providerId={provider.id}
            protocol={provider.protocol}
            readOnly={readOnly}
          />
        ) : (
          <div className="divide-y divide-[var(--hairline)]">
            {/* 通栏双列：名称 + API 地址 */}
            <div className="grid grid-cols-1 gap-3 pb-3 md:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-aux text-ink-fg-1">{t('settings.providers.displayName')}</span>
                <Input
                  disabled={readOnly}
                  readOnly={busy}
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={() => {
                    if (!busy && nameDraft !== provider.displayName) {
                      void patch({ displayName: nameDraft })
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter' && !busy && nameDraft !== provider.displayName) {
                      void patch({ displayName: nameDraft })
                    }
                  }}
                  className="h-8 w-full"
                  aria-label={t('settings.providers.displayName')}
                />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-aux text-ink-fg-1">{t('settings.providers.baseUrl')}</span>
                <Input
                  disabled={readOnly}
                  readOnly={busy}
                  value={baseUrlDraft}
                  placeholder={t('settings.providers.baseUrlPlaceholder')}
                  onChange={(e) => setBaseUrlDraft(e.target.value)}
                  onBlur={() => {
                    if (!busy && baseUrlDraft !== provider.baseUrl) {
                      void patch({ baseUrl: baseUrlDraft })
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter' && !busy && baseUrlDraft !== provider.baseUrl) {
                      void patch({ baseUrl: baseUrlDraft })
                    }
                  }}
                  className="h-8 w-full font-mono text-aux"
                  aria-label={t('settings.providers.baseUrl')}
                />
                {isOpencodeBaseUrl(baseUrlDraft) && (
                  <p className="mt-1 text-aux text-ink-fg-2">
                    {t('settings.providers.headers.opencodeSessionHint')}
                  </p>
                )}
              </div>
            </div>

            <FieldRow label={t('settings.providers.apiKey.label')}>
              <div className="flex max-w-xl flex-wrap items-center gap-1.5">
                <div className="relative min-w-[180px] flex-1">
                  <Input
                    type={showKey ? 'text' : 'password'}
                    disabled={readOnly}
                    readOnly={busy}
                    value={keyDraft}
                    placeholder={keyPlaceholder}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    onBlur={() => {
                      if (keyDraft.trim().length > 0 && !busy) void submitPrimaryKey()
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter') void submitPrimaryKey()
                    }}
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
                      onMouseDown={(e) => e.preventDefault()}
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
                {!readOnly && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy || keyDraft.trim().length === 0}
                    onClick={() => void submitPrimaryKey()}
                  >
                    {t('settings.providers.apiKey.save')}
                  </Button>
                )}
                {provider.hasKey && !readOnly && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onMouseDown={keepInputFocus}
                    onClick={() => {
                      setKeyDraft('')
                      clearSecret('apiKey')
                    }}
                    aria-label={t('settings.providers.apiKey.clearAria')}
                  >
                    {t('settings.providers.apiKey.clear')}
                  </Button>
                )}
                <SavedIndicator status={keySaveStatus} />
              </div>
            </FieldRow>

            {/* 多 Key 429 冷却轮换池 */}
            <div className="py-2">
              <button
                type="button"
                aria-expanded={poolOpen}
                onClick={() => setPoolOpen((v) => !v)}
                className="flex min-h-6 w-full items-center gap-1.5 rounded-[var(--r-ctl)] text-left text-aux text-ink-fg-1 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              >
                <CollapseChevron expanded={poolOpen} size={14} className="text-ink-fg-2" />
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  {t('settings.providers.keyPool.title')}
                  {(provider.extraKeyLast4s?.length ?? 0) > 0 && (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      {provider.extraKeyLast4s?.map((last4, idx) => (
                        <Chip key={`${last4}-${idx}`} className="font-mono">
                          ····{last4}
                        </Chip>
                      ))}
                    </span>
                  )}
                </span>
              </button>
              {poolOpen && (
                <div className="mt-2 flex flex-col gap-2 pl-5">
                  <p className="text-aux text-ink-fg-2">{t('settings.providers.keyPool.helper')}</p>
                  <textarea
                    rows={3}
                    disabled={readOnly}
                    readOnly={busy}
                    value={extraKeysText}
                    onChange={(e) => setExtraKeysText(e.target.value)}
                    placeholder={t('settings.providers.keyPool.placeholder')}
                    aria-label={t('settings.providers.keyPool.title')}
                    className="input-surface w-full max-w-xl rounded-[var(--r-ctl)] border border-ink-border p-2 font-mono text-aux text-ink-fg placeholder:text-ink-fg-3 focus-visible:border-coral/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                  />
                  {!readOnly && (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={busy || extraKeysText.trim().length === 0}
                        onClick={() => void submitExtraPool()}
                      >
                        {t('settings.providers.keyPool.save')}
                      </Button>
                      {(provider.extraKeyLast4s?.length ?? 0) > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => clearSecret('extraApiKeys')}
                        >
                          {t('settings.providers.keyPool.clear')}
                        </Button>
                      )}
                      <SavedIndicator status={poolSaveStatus} />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 增量自定义 Header */}
            <div className="py-2">
              <button
                type="button"
                aria-expanded={headersOpen}
                onClick={() => setHeadersOpen((v) => !v)}
                className="flex min-h-6 w-full items-center gap-1.5 rounded-[var(--r-ctl)] text-left text-aux text-ink-fg-1 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              >
                <CollapseChevron expanded={headersOpen} size={14} className="text-ink-fg-2" />
                <span className="inline-flex items-center gap-2">
                  <span>{t('settings.providers.headers.label')}</span>
                  {provider.headerNames.length > 0 && (
                    <span className="tabular-nums text-ink-fg-2">{provider.headerNames.length}</span>
                  )}
                </span>
              </button>
              {headersOpen && (
                <div className="mt-2 pl-1">
                  <IncrementalHeadersEditor
                    headerNames={provider.headerNames}
                    readOnly={readOnly}
                    busy={busy}
                    onPatch={(hp) => patch({ headerPatch: hp })}
                    onRemove={(name) => clearSecret(`header:${name}`)}
                  />
                </div>
              )}
            </div>

            {/* 出站隐私占位符脱敏 */}
            <FieldRow label={t('settings.providers.privacyMask.label')}>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-3">
                  <Switch
                    checked={provider.privacyMaskEnabled === true}
                    disabled={readOnly}
                    onCheckedChange={(v: boolean) =>
                      actions.toggle(provider, 'privacyMaskEnabled', v)
                    }
                    aria-label={t('settings.providers.privacyMask.aria', {
                      name: provider.displayName || provider.id
                    })}
                  />
                  <Button type="button" variant="secondary" size="sm" onClick={onOpenPrivacyRules}>
                    {t('settings.providers.privacyMask.configureRules')}
                  </Button>
                </div>
                <p className="text-aux text-ink-fg-2">{t('settings.providers.privacyMask.helper')}</p>
              </div>
            </FieldRow>

            {/* 指定探测模型（搭配顶部测试连接按钮使用） */}
            {models.length > 0 && (
              <FieldRow label={t('settings.providers.test.modelAria')}>
                <Select value={selectedTestModel} onValueChange={setSelectedTestModel}>
                  <SelectTrigger
                    className="w-[240px]"
                    aria-label={t('settings.providers.test.modelAria')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__auto__">
                      {t('settings.providers.test.modelAuto')}
                    </SelectItem>
                    {models.map((m) => (
                      <SelectItem key={m.id} value={m.id} className="font-mono">
                        {m.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FieldRow>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
