// task 07-12 P3 & Magpie Workbench Upgrade — Settings「模型服务」纵向服务商列表 + 配置弹窗。
//
// 仅在 /chat/config.providerRegistryEnabled=true 时由 AiTab 渲染（flag off → 旧「LLM 网关」
// 字节级不变）。远程 web 全区只读渲染（写端点 verify_local_token → 远程 403，双保险）。
//
// 布局：
//   - 纵向紧凑可拖拽列表（@dnd-kit/sortable）：品牌图标 + 名称/协议/默认 + 健康状态/模型计数 +
//     行内启停开关 + 「配置」按钮（不撑高页面，下方全局模型与翻译区块一屏可见）。
//   - 点击任意行或「配置」弹出 820px 宽弹窗，内部「模型列表 / 连接与安全」双 Tab 分离，
//     模型表格独享完整弹窗宽度。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronRight, GripVertical, Loader2, Plus, RefreshCw } from 'lucide-react'

import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { ProviderBrandIcon } from '@shared/components/icons/providers'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@shared/components/ui/dialog'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Switch } from '@shared/components/ui/switch'
import {
  LLM_PROVIDER_HIDE_SCOPE,
  LLM_SECRET_CLEAR_SCOPE,
  isLocalNoKeyProvider,
  reorderLlmProviders,
  useLlmProviders,
  withPendingClears,
  type LlmProviderSummary
} from '@shared/hooks/useLlmProviders'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { inOrder } from '@shared/lib/inOrder'
import { qk } from '@shared/lib/queryKeys'
import { useModelCatalogStatus } from '@shared/modelCatalog/useModelCatalog'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import {
  AI_TAB_ANCHOR_IDS,
  AI_TAB_ANCHOR_SCROLL_MT,
  llmProviderAnchorId,
  scrollToAnchorWhenReady
} from '../aiTabAnchors'
import { Section } from '../parts/Section'
import { AddProviderDialog, type CreatedProviderOutcome } from './AddProviderDialog'
import { ProviderDetailPane } from './ProviderDetailPane'
import { providerErrorText } from './providerErrorText'
import { useProviderActions, useProviderUsage } from './useProviderActions'

function isWebBuild(): boolean {
  return (
    (import.meta as unknown as { env?: { VITE_BUILD_TARGET?: string } }).env?.VITE_BUILD_TARGET ===
    'web'
  )
}

function providerIdFromAnchor(anchorId: string): string | null {
  const prefix = llmProviderAnchorId('')
  return anchorId.startsWith(prefix) ? anchorId.slice(prefix.length) : null
}

function inOrderOf(
  providers: readonly LlmProviderSummary[],
  ids: readonly string[]
): LlmProviderSummary[] {
  const rank = new Map(ids.map((id, index) => [id, index]))
  return [...providers].sort(
    (a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length)
  )
}

/** 状态点和它旁边的说明。绿色只表示现在这套设置最近一次测试连接成功，存了 Key 不算。 */
function providerStatus(
  provider: LlmProviderSummary,
  t: TFunction,
  locale: string
): { dot: string; label: string } {
  if (!provider.enabled)
    return { dot: 'bg-ink-fg-3/50', label: t('settings.providers.disabledBadge') }
  if (!provider.hasKey && !isLocalNoKeyProvider(provider.id))
    return { dot: 'bg-warn', label: t('settings.providers.keyMissingBadge') }
  const last = provider.lastTest
  if (!last)
    return {
      dot: 'border border-ink-fg-3',
      label: t(
        provider.hasKey ? 'settings.providers.status.untested' : 'settings.providers.status.untestedNoKey'
      )
    }
  if (last.stale)
    return { dot: 'border border-ink-fg-3', label: t('settings.providers.status.changed') }
  const time = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(last.testedAt)
  return last.ok
    ? { dot: 'bg-ok', label: t('settings.providers.status.lastOk', { time }) }
    : {
        dot: 'bg-fail',
        label: t('settings.providers.status.lastFailed', {
          time,
          reason: providerErrorText(last.error, t).message
        })
      }
}

function SortableProviderRow({
  provider,
  usedBy,
  readOnly,
  onOpen,
  onToggleEnabled
}: {
  provider: LlmProviderSummary
  /** 正在用它的功能，没有则为 null。 */
  usedBy: string | null
  readOnly: boolean
  onOpen: () => void
  onToggleEnabled: (enabled: boolean) => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: provider.id,
    disabled: readOnly
  })
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition
  }

  const enabledCount = provider.enabledModelCount ?? 0
  const totalCount = provider.totalModelCount ?? 0

  const status = providerStatus(provider, t, i18n.language)

  return (
    <div
      ref={setNodeRef}
      style={style}
      id={llmProviderAnchorId(provider.id)}
      className={cn(
        'group flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-ink-2/60',
        AI_TAB_ANCHOR_SCROLL_MT,
        isDragging && 'relative z-10 rounded-lg bg-ink-2 opacity-75 shadow-sm'
      )}
    >
      {!readOnly && (
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={t('settings.providers.dragAria', {
            name: provider.displayName || provider.id
          })}
          className="-ml-1 shrink-0 cursor-grab touch-none rounded p-1 text-ink-fg-3 opacity-55 transition-opacity hover:opacity-100 active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </button>
      )}

      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-ink-border-soft bg-ink-2">
          <ProviderBrandIcon
            customIcon={provider.customIcon}
            providerId={provider.id}
            protocol={provider.protocol}
            variant="color"
            className="size-5 shrink-0"
          />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-body font-medium text-ink-fg">
              {provider.displayName || provider.id}
            </span>
            <span className="shrink-0 rounded bg-ink-3 px-1.5 py-0.5 font-mono text-meta text-ink-fg-2">
              {provider.protocol}
            </span>
            {provider.isDefault && (
              <span className="shrink-0 whitespace-nowrap rounded bg-ink-3 px-1.5 py-0.5 text-aux leading-none text-ink-fg-2">
                {t('settings.providers.defaultBadge')}
              </span>
            )}
            {provider.privacyMaskEnabled && (
              <span className="shrink-0 whitespace-nowrap rounded bg-ok/12 px-1.5 py-0.5 text-aux leading-none text-ok">
                {t('settings.providers.privacyMaskBadge')}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              className={cn('size-1.5 shrink-0 rounded-full', status.dot)}
            />
            <span className="text-aux text-ink-fg-3">{status.label}</span>
            {totalCount > 0 && (
              <span className="font-mono text-meta tabular-nums text-ink-fg-3">
                {`${enabledCount}/${totalCount}`}
              </span>
            )}
          </div>
          {usedBy && (
            <div className="mt-0.5 text-aux text-ink-fg-3">
              {t('settings.providers.inUseBy', { features: usedBy })}
            </div>
          )}
        </div>
      </button>

      <div className="flex shrink-0 items-center gap-2.5">
        <Switch
          checked={provider.enabled}
          disabled={readOnly}
          onCheckedChange={onToggleEnabled}
          aria-label={t('settings.providers.enabledAria', {
            name: provider.displayName || provider.id
          })}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onOpen}
          aria-label={t('settings.providers.configureAria', {
            name: provider.displayName || provider.id
          })}
        >
          <span>{t('settings.providers.configureButton')}</span>
          <ChevronRight className="size-3.5 text-ink-fg-2" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}

export function ModelServicesSection(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const isWeb = isWebBuild()
  const { providers: loaded, isLoading, isError, error, refetch } = useLlmProviders(true)
  const catalog = useModelCatalogStatus()

  const [editingProviderId, setEditingProviderId] = React.useState<string | null>(null)
  const [created, setCreated] = React.useState<{
    id: string
    outcome: CreatedProviderOutcome
  } | null>(null)
  const [addOpen, setAddOpen] = React.useState(false)
  // 松手那一刻的顺序。缓存要晚一拍才通知到这里，不先按它排，行会弹回原位再跳过去；`loaded`
  // 一变（乐观值到了，或保存失败退回来了）就不再用它。
  const [dropped, setDropped] = React.useState<{
    ids: string[]
    over: LlmProviderSummary[]
  } | null>(null)
  const actions = useProviderActions()
  const usageOf = useProviderUsage()
  useRegisterPaletteCommands(
    'llm-providers',
    [
      {
        id: 'add',
        label: t('palette.commands.addProvider'),
        keywords: ['add provider', 'model provider', '添加服务商', '模型服务'],
        icon: Plus,
        enabled: !isWeb,
        run: () => setAddOpen(true)
      }
    ],
    { title: t('palette.context.providers'), level: 'page' }
  )

  // 排序按完整列表算：正在删除的那几个可能被撤销，要留在原来的位置。
  const ordered = React.useMemo(
    () => (dropped?.over === loaded ? inOrderOf(loaded, dropped.ids) : loaded),
    [loaded, dropped]
  )
  const deleting = useDeferredHidden(LLM_PROVIDER_HIDE_SCOPE)
  const clearing = useDeferredHidden(LLM_SECRET_CLEAR_SCOPE)
  const providers = React.useMemo(
    () => ordered.filter((p) => !deleting.has(p.id)).map((p) => withPendingClears(p, clearing)),
    [ordered, deleting, clearing]
  )

  const reorder = useOptimisticMutation({
    mutationFn: (ids: string[]) => inOrder('llm-provider-order', () => reorderLlmProviders(ids)),
    optimistic: (ids) => [
      patchCache<{ providers: LlmProviderSummary[] }>(
        qk.llm.providers(),
        (current) => ({ ...current, providers: inOrderOf(current.providers, ids) }),
        { exact: true }
      )
    ],
    errorTitle: t('settings.providers.reorderFailed')
  })

  // 监听来自 ModelPicker 齿轮跳锚点的选择事件（深链直达某家配置弹窗）。
  React.useEffect(() => {
    const pickFromAnchor = (anchorId: string): void => {
      const pid = providerIdFromAnchor(anchorId)
      if (pid) setEditingProviderId(pid)
    }
    if (typeof window !== 'undefined' && window.location.hash) {
      pickFromAnchor(window.location.hash.slice(1))
    }
    const onFocusAnchor = (evt: Event): void => {
      const id = (evt as CustomEvent<string>).detail
      if (typeof id === 'string') pickFromAnchor(id)
    }
    const onHash = (): void => {
      pickFromAnchor(window.location.hash.slice(1))
    }
    window.addEventListener('mailagent:focus-anchor', onFocusAnchor)
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('mailagent:focus-anchor', onFocusAnchor)
      window.removeEventListener('hashchange', onHash)
    }
  }, [])

  const editingProvider = React.useMemo(
    () => (editingProviderId ? providers.find((p) => p.id === editingProviderId) ?? null : null),
    [providers, editingProviderId]
  )

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  function handleDragEnd(event: DragEndEvent): void {
    if (isWeb) return
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = ordered.findIndex((p) => p.id === active.id)
    const newIndex = ordered.findIndex((p) => p.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    const ids = arrayMove(ordered, oldIndex, newIndex).map((p) => p.id)
    setDropped({ ids, over: loaded })
    reorder.mutate(ids)
  }

  // 等弹窗关完再滚：提前滚的话，弹窗关闭时会把焦点还给列表里的按钮，页面又跳回来。
  const openPrivacyRulesRef = React.useRef(false)
  function handleDialogClosed(event: Event): void {
    if (!openPrivacyRulesRef.current) return
    openPrivacyRulesRef.current = false
    event.preventDefault()
    scrollToAnchorWhenReady(AI_TAB_ANCHOR_IDS.privacyMask)
  }

  async function handleCatalogRefresh(): Promise<void> {
    const result = await catalog.forceRefresh()
    if (result.status === 'failed') {
      toastFailure({
        title: t('settings.providers.catalogSyncFailed'),
        error: result.error,
        t,
        detail: t('settings.providers.catalogSyncFailedDetail')
      })
    } else {
      toastSuccess(
        t(
          result.status === 'updated'
            ? 'settings.providers.catalogUpdated'
            : 'settings.providers.catalogUpToDate'
        )
      )
    }
  }

  // 目录的生成日期是不带时区的「年-月-日」，按 UTC 显示才不会差一天。
  const catalogDate = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeZone: 'UTC'
  }).format(new Date(catalog.generatedAt))

  function openProvider(id: string | null): void {
    setCreated(null)
    setEditingProviderId(id)
  }

  let content: React.ReactNode
  if (isError) {
    content = (
      <QueryErrorState
        title={t('settings.providers.loadError')}
        error={error}
        retryLabel={t('common.reload')}
        onRetry={refetch}
      />
    )
  } else if (isLoading) {
    content = (
      <div className="flex items-center gap-2 px-4 py-3.5 text-aux text-ink-fg-2">
        <Loader2 className="size-3.5 shrink-0 animate-spin" />
        {t('settings.providers.loading')}
      </div>
    )
  } else if (providers.length === 0) {
    content = (
      <div className="px-4 py-3.5 text-aux text-ink-fg-3">{t('settings.providers.empty')}</div>
    )
  } else {
    content = (
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={providers.map((p) => p.id)}
          strategy={verticalListSortingStrategy}
        >
          <div className="divide-y divide-ink-border-soft">
            {providers.map((p) => (
              <SortableProviderRow
                key={p.id}
                provider={p}
                usedBy={usageOf(p.id)}
                readOnly={isWeb}
                onOpen={() => openProvider(p.id)}
                onToggleEnabled={(v) => actions.toggle(p, 'enabled', v)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>
    )
  }

  return (
    <Section
      title={t('settings.providers.title')}
      helper={t('settings.providers.helper')}
      meta={
        <div className="flex items-center gap-3">
          <HoverTip text={t('settings.providers.catalogTip')} side="bottom" portal>
            <button
              type="button"
              disabled={catalog.refreshing}
              onClick={() => void handleCatalogRefresh()}
              aria-label={`${t('settings.providers.catalogRefresh')} · ${t('settings.providers.catalogStatus', { date: catalogDate })}`}
              className="inline-flex items-center gap-1 font-sans text-aux text-ink-fg-3 transition-colors hover:text-ink-fg disabled:opacity-50"
            >
              {catalog.refreshing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {catalog.refreshing
                ? t('settings.providers.catalogRefreshing')
                : t('settings.providers.catalogStatus', { date: catalogDate })}
            </button>
          </HoverTip>
          {!isWeb && (
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="flex items-center gap-1 text-aux font-medium text-ink-fg-2 transition-colors hover:text-ink-fg"
            >
              <Plus className="size-3.5" />
              {t('settings.providers.addButton')}
            </button>
          )}
        </div>
      }
    >
      {content}

      <Dialog
        open={editingProvider !== null}
        onOpenChange={(open) => {
          if (!open) openProvider(null)
        }}
      >
        <DialogContent
          onCloseAutoFocus={handleDialogClosed}
          className="flex max-h-[85vh] w-[92vw] max-w-[820px] flex-col gap-0 overflow-hidden p-0"
        >
          <DialogTitle className="sr-only">
            {editingProvider ? editingProvider.displayName || editingProvider.id : ''}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('settings.providers.helper')}
          </DialogDescription>
          {editingProvider && (
            <ProviderDetailPane
              key={editingProvider.id}
              provider={editingProvider}
              readOnly={isWeb}
              actions={actions}
              usedBy={usageOf(editingProvider.id)}
              created={created?.id === editingProvider.id ? created.outcome : null}
              onClose={() => openProvider(null)}
              onOpenPrivacyRules={() => {
                openPrivacyRulesRef.current = true
                openProvider(null)
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      {!isWeb && (
        <AddProviderDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          existingIds={providers.map((p) => p.id)}
          onCreated={(id, outcome) => {
            setCreated({ id, outcome })
            setEditingProviderId(id)
          }}
        />
      )}
    </Section>
  )
}
