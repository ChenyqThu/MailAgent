// Wave 3 `managed_local` 连接器 UI 子面板（浏览器 3 模式选择器 / macOS TCC 权限诊断 / 像素脱敏告知）。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AppWindowIcon,
  Check,
  Copy,
  DownloadIcon,
  ExternalLink,
  KeyRoundIcon,
  RefreshCwIcon,
  ShieldCheckIcon
} from '@shared/components/icons'

import { BrowserCookieManagerPanel } from '@shared/components/browser/BrowserCookieManagerPanel'

import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { Input } from '@shared/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { Switch } from '@shared/components/ui/switch'
import { Row } from '@shared/components/settings/parts/Row'
import { SettingSelect } from '@shared/components/settings/parts/SettingSelect'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { cn } from '@shared/lib/cn'
import { inOrder } from '@shared/lib/inOrder'
import { qk } from '@shared/lib/queryKeys'
import { toastSuccess } from '@shared/state/toast'
import type {
  ChromeProfileSummary,
  ConnectorInstallStatus,
  ConnectorSummary,
  ManagedBrowserMode,
  ManagedDesktopMode,
  SystemPermissionKind,
  SystemPermissionState,
  SystemPermissionsStatus
} from '@shared/api/types'

import {
  CHROME_REMOTE_DEBUGGING_URL,
  MANAGED_BROWSER_MODES,
  MANAGED_DESKTOP_MODES,
  connectorErrorText,
  copyTextToClipboard,
  fetchSystemPermissions,
  formatEpoch,
  isManagedBrowserMode,
  isManagedDesktopMode,
  openSystemPermissionPane,
  requestSystemPermission,
  toastConnectorFailure
} from './consoleShared'
import { LoadFailure } from './parts'

type RuntimePatch = {
  mode: ManagedBrowserMode
  browser_mode: ManagedBrowserMode
  headless?: boolean
}

/** 诚实像素隐私告知：明确说明 privacyMaskMiddleware 仅脱敏出站文本，不对截图或屏幕画面打码。 */
export function ManagedPixelPrivacyNotice({
  className
}: {
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Surface className={className}>
      <div className="text-aux font-semibold text-warn">
        {t('settings.connectors.managed.pixelPrivacyTitle')}
      </div>
      <p className="mt-0.5 text-aux text-ink-fg-2">
        {t('settings.connectors.managed.pixelPrivacyBody')}
      </p>
    </Surface>
  )
}

/** 浏览器连接模式和桌面控制驱动的单选项：整行可点，标题、推荐标签、说明。 */
function ModeOption({
  value,
  active,
  tabStop,
  isWeb,
  title,
  description,
  recommended
}: {
  value: string
  active: boolean
  tabStop: boolean
  isWeb: boolean
  title: string
  description: string
  recommended: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const id = React.useId()
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-2.5 py-2',
        isWeb && 'cursor-not-allowed',
        isWeb && !active && 'opacity-60'
      )}
    >
      <RadioGroupItem
        value={value}
        // 还没有任何一项获得过焦点时，Radix 让每一项都是 -1、靠组容器转交；这里让 Tab 直接停在选中项。
        tabIndex={tabStop ? 0 : -1}
        disabled={isWeb}
        // 读屏名字要带上推荐标签和说明。
        aria-labelledby={`${id}-title ${id}-badge ${id}-desc`}
        className="mt-[3px] shrink-0"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span id={`${id}-title`} className="text-body text-ink-fg">
            {title}
          </span>
          {recommended ? (
            <span id={`${id}-badge`} className="flex">
              <Chip>{t('settings.connectors.managed.recommendedBadge')}</Chip>
            </span>
          ) : null}
        </span>
        <span id={`${id}-desc`} className="block text-aux text-ink-fg-2">
          {description}
        </span>
      </span>
    </label>
  )
}

/** `browser_use`（`@playwright/mcp`）三种浏览器连接模式选择器、内置受管浏览器控制与 Chrome 凭据导入。 */
export function ManagedBrowserModeSection({
  connectorId,
  currentMode,
  supportedModes,
  isWeb,
  runtimeInstalled = true,
  headless = true,
  runtimeConfig
}: {
  connectorId: string
  currentMode: ManagedBrowserMode
  supportedModes: string[]
  isWeb: boolean
  runtimeInstalled?: boolean
  headless?: boolean
  runtimeConfig?: Record<string, unknown> | null
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const [copiedCdp, setCopiedCdp] = React.useState(false)
  const [selectedProfile, setSelectedProfile] = React.useState('Default')
  const [domainFilterText, setDomainFilterText] = React.useState('')
  const [importingCookies, setImportingCookies] = React.useState(false)
  const [launchingWindow, setLaunchingWindow] = React.useState(false)
  const [showDomainPicker, setShowDomainPicker] = React.useState(false)

  const modes: ManagedBrowserMode[] = React.useMemo(() => {
    const filtered = supportedModes.filter(isManagedBrowserMode)
    return filtered.length > 0 ? filtered : [...MANAGED_BROWSER_MODES]
  }, [supportedModes])

  const canQueryChromeProfiles =
    !isWeb &&
    runtimeInstalled &&
    currentMode === 'isolated_profile' &&
    typeof api.connector.chromeProfiles === 'function'

  const chromeProfilesQuery = useQuery<{ profiles: ChromeProfileSummary[] }>({
    queryKey: qk.connectorChromeProfiles(),
    queryFn: () => api.connector.chromeProfiles!(),
    enabled: canQueryChromeProfiles,
    staleTime: 30_000,
    retry: false,
    meta: { optional: '读不到 Chrome 的用户配置列表时退回 Default 配置，导入仍然可用' }
  })

  const chromeProfiles = chromeProfilesQuery.data?.profiles ?? []
  const effectiveProfileId =
    chromeProfiles.length > 0 && !chromeProfiles.some((p) => p.profile_id === selectedProfile)
      ? chromeProfiles[0].profile_id
      : selectedProfile

  const lastImportedProfile =
    typeof runtimeConfig?.last_imported_profile === 'string'
      ? runtimeConfig.last_imported_profile
      : null
  const lastImportedCount =
    typeof runtimeConfig?.last_imported_count === 'number'
      ? runtimeConfig.last_imported_count
      : null
  const lastImportedTime = formatEpoch(
    typeof runtimeConfig?.last_imported_at === 'number' ? runtimeConfig.last_imported_at : null
  )

  // 模式和「无界面运行」都改写列表与安装状态里的运行配置：点下去立刻变，失败退回并报错。
  // 写入按连接器排队，连点几次时服务器上留下的是最后一次。
  const writeRuntime = useOptimisticMutation({
    mutationFn: (patch: RuntimePatch) =>
      inOrder(`connector-runtime:${connectorId}`, () =>
        api.connector.setRuntimeOptions!(connectorId, patch)
      ),
    optimistic: (patch) => [
      patchCache<ConnectorSummary[]>(
        qk.connectors(),
        (rows) =>
          rows.map((c) =>
            c.connector_id === connectorId
              ? {
                  ...c,
                  runtime_mode: patch.mode,
                  runtime_config: { ...c.runtime_config, ...patch }
                }
              : c
          ),
        { exact: true }
      ),
      patchCache<ConnectorInstallStatus>(
        qk.connectorInstallStatus(connectorId),
        (status) => ({
          ...status,
          mode: patch.mode,
          runtime_config: { ...status.runtime_config, ...patch }
        }),
        { exact: true }
      )
    ],
    errorTitle: (patch) =>
      patch.headless === undefined
        ? t('settings.connectors.toast.modeFailed')
        : t('settings.toggleFailed', { name: t('settings.connectors.managed.headlessTitle') }),
    errorDetail: (err) => connectorErrorText(err, t)
  })

  function handleSelectMode(nextMode: ManagedBrowserMode): void {
    if (isWeb || nextMode === currentMode || !api.connector.setRuntimeOptions) return
    writeRuntime.mutate({ mode: nextMode, browser_mode: nextMode })
  }

  function handleToggleHeadless(next: boolean): void {
    if (isWeb || !api.connector.setRuntimeOptions) return
    writeRuntime.mutate({
      mode: 'isolated_profile',
      browser_mode: 'isolated_profile',
      headless: next
    })
  }

  async function handleImportChromeCookies(): Promise<void> {
    if (isWeb || importingCookies || !api.connector.importChromeCookies) return
    setImportingCookies(true)
    try {
      const domainFilters = domainFilterText
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      const res = await api.connector.importChromeCookies({
        profile_id: effectiveProfileId,
        ...(domainFilters.length > 0 ? { domain_filters: domainFilters } : {})
      })
      await qc.invalidateQueries({ queryKey: qk.connectors() })
      await qc.invalidateQueries({ queryKey: qk.connectorInstallStatus(connectorId) })
      toastSuccess(
        t('settings.connectors.managed.importChromeDone', {
          count: res.imported,
          profile: res.profile_id
        })
      )
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.managed.importChromeFailed'), err, t)
    } finally {
      setImportingCookies(false)
    }
  }

  async function handleLaunchManagedWindow(): Promise<void> {
    if (isWeb || launchingWindow || !api.connector.launchBrowserWindow) return
    setLaunchingWindow(true)
    try {
      await api.connector.launchBrowserWindow()
      toastSuccess(t('settings.connectors.managed.launchWindowDone'))
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.managed.launchWindowFailed'), err, t)
    } finally {
      setLaunchingWindow(false)
    }
  }

  async function handleCopyCdpUrl(): Promise<void> {
    const ok = await copyTextToClipboard(CHROME_REMOTE_DEBUGGING_URL)
    if (ok) {
      setCopiedCdp(true)
      toastSuccess(t('settings.connectors.managed.copiedCdpUrl'))
      window.setTimeout(() => setCopiedCdp(false), 1800)
    }
  }

  return (
    <section aria-label={t('settings.connectors.managed.browserModeTitle')} className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-body font-semibold text-ink-fg">
            {t('settings.connectors.managed.browserModeTitle')}
          </h3>
          <p className="text-aux text-ink-fg-2">
            {t('settings.connectors.managed.browserModeHelper')}
          </p>
        </div>
        {isWeb ? (
          <span className="text-aux text-ink-fg-2">
            {t('settings.connectors.managed.webDisabledShort')}
          </span>
        ) : null}
      </div>

      <RadioGroup
        className="mt-1 gap-0 divide-y divide-[var(--hairline)]"
        aria-label={t('settings.connectors.managed.browserModeTitle')}
        value={currentMode}
        onValueChange={(mode) => handleSelectMode(mode as ManagedBrowserMode)}
      >
        {modes.map((mode) => (
          <ModeOption
            key={mode}
            value={mode}
            active={currentMode === mode}
            tabStop={currentMode === mode || !modes.includes(currentMode)}
            isWeb={isWeb}
            title={t(`settings.connectors.managed.modes.${mode}.title`)}
            description={t(`settings.connectors.managed.modes.${mode}.desc`)}
            recommended={mode === 'isolated_profile'}
          />
        ))}
      </RadioGroup>

      {currentMode === 'isolated_profile' ? (
        <Surface padding="none" className="mt-2 divide-y divide-[var(--hairline)] px-3">
          <Row
            label={t('settings.connectors.managed.headlessTitle')}
            helper={t('settings.connectors.managed.headlessDesc')}
          >
            <Switch
              checked={headless}
              disabled={isWeb || !api.connector.setRuntimeOptions}
              aria-label={t('settings.connectors.managed.headlessTitle')}
              onCheckedChange={handleToggleHeadless}
            />
          </Row>

          {!isWeb && runtimeInstalled ? (
            <div className="py-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-body text-ink-fg">
                    {t('settings.connectors.managed.importChromeTitle')}
                  </div>
                  <p className="text-aux text-ink-fg-2">
                    {t('settings.connectors.managed.importChromeDesc')}
                  </p>
                </div>
                {typeof api.connector.launchBrowserWindow === 'function' ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    pending={launchingWindow}
                    onClick={() => void handleLaunchManagedWindow()}
                  >
                    <AppWindowIcon size={14} />
                    {t('settings.connectors.managed.launchWindowButton')}
                  </Button>
                ) : null}
              </div>

              {typeof api.connector.importChromeCookies === 'function' ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <SettingSelect
                    ariaLabel={t('settings.connectors.managed.chromeProfileLabel')}
                    value={effectiveProfileId}
                    disabled={importingCookies || chromeProfilesQuery.isFetching}
                    onChange={setSelectedProfile}
                    options={
                      chromeProfiles.length > 0
                        ? chromeProfiles.map((prof) => ({
                            value: prof.profile_id,
                            label: prof.user_name
                              ? `${prof.name} (${prof.user_name})`
                              : `${prof.name} (${prof.profile_id})`
                          }))
                        : [{ value: 'Default', label: 'Default' }]
                    }
                  />
                  <Input
                    value={domainFilterText}
                    onChange={(e) => setDomainFilterText(e.target.value)}
                    placeholder={t('settings.connectors.managed.domainFilterPlaceholder')}
                    aria-label={t('settings.connectors.managed.domainFilterPlaceholder')}
                    className="min-w-[200px] flex-1"
                  />
                  <Button
                    size="sm"
                    type="button"
                    pending={importingCookies}
                    pendingLabel={t('settings.connectors.managed.importingChromeButton')}
                    onClick={() => void handleImportChromeCookies()}
                  >
                    <DownloadIcon size={14} />
                    {t('settings.connectors.managed.importChromeButton')}
                  </Button>
                </div>
              ) : null}

              {lastImportedProfile != null && lastImportedCount != null ? (
                <p className="mt-1.5 text-aux tabular-nums text-ink-fg-2">
                  {t('settings.connectors.managed.lastImportedSummary', {
                    profile: lastImportedProfile,
                    count: lastImportedCount,
                    time: lastImportedTime ?? '-'
                  })}
                </p>
              ) : null}

              <p className="mt-1 text-aux text-ink-fg-2">
                {t('settings.connectors.managed.launchWindowHint')}
              </p>

              {typeof api.connector.chromeCookieDomains === 'function' ||
              typeof api.connector.managedCookieDomains === 'function' ? (
                <div className="mt-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    onClick={() => setShowDomainPicker((prev) => !prev)}
                  >
                    <KeyRoundIcon size={14} />
                    {showDomainPicker
                      ? t('settings.connectors.managed.hideDomainsButton')
                      : t('settings.connectors.managed.selectDomainsButton')}
                  </Button>
                  {showDomainPicker ? (
                    <div className="mt-2.5">
                      <BrowserCookieManagerPanel
                        initialTab="import"
                        compact
                        onClose={() => setShowDomainPicker(false)}
                        onImported={() => {
                          void qc.invalidateQueries({ queryKey: qk.connectors() })
                          void qc.invalidateQueries({
                            queryKey: qk.connectorInstallStatus(connectorId)
                          })
                        }}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </Surface>
      ) : null}

      {currentMode === 'cdp_chrome' ? (
        <Surface className="mt-2">
          <div className="text-body text-ink-fg">
            {t('settings.connectors.managed.cdpGuideTitle')}
          </div>
          <p className="text-aux text-ink-fg-2">
            {t('settings.connectors.managed.cdpGuideBody')}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="rounded-[var(--r-tag)] bg-ink-fg/[0.06] px-2 py-1 font-mono text-aux text-ink-fg">
              {CHROME_REMOTE_DEBUGGING_URL}
            </code>
            <Button
              size="sm"
              variant="secondary"
              type="button"
              onClick={() => void handleCopyCdpUrl()}
            >
              {copiedCdp ? <Check /> : <Copy />}
              {copiedCdp
                ? t('settings.connectors.managed.copiedCdpUrl')
                : t('settings.connectors.managed.copyCdpUrl')}
            </Button>
          </div>
        </Surface>
      ) : null}
    </section>
  )
}

const TCC_TONE: Record<SystemPermissionState, StatusTextTone> = {
  granted: 'neutral',
  denied: 'fail',
  unknown: 'warn',
  unsupported: 'neutral'
}

function normalizePermissionState(raw: string | undefined): SystemPermissionState {
  if (raw === 'granted' || raw === 'denied' || raw === 'unsupported') return raw
  return 'unknown'
}

/** `desktop_use` 桌面控制驱动选择器（CuaDriver 后台驱动 vs Agent Desktop）。 */
export function ManagedDesktopModeSection({
  connectorId,
  currentMode,
  supportedModes,
  isWeb
}: {
  connectorId: string
  currentMode: ManagedDesktopMode
  supportedModes: string[]
  isWeb: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()

  const modes: ManagedDesktopMode[] = React.useMemo(() => {
    const filtered = supportedModes.filter(isManagedDesktopMode)
    return filtered.length > 0 ? filtered : [...MANAGED_DESKTOP_MODES]
  }, [supportedModes])

  const writeDesktopMode = useOptimisticMutation({
    mutationFn: (nextMode: ManagedDesktopMode) =>
      inOrder(`connector-runtime:${connectorId}`, () =>
        api.connector.setRuntimeOptions!(connectorId, {
          mode: nextMode,
          desktop_mode: nextMode
        })
      ),
    optimistic: (nextMode) => [
      patchCache<ConnectorSummary[]>(
        qk.connectors(),
        (rows) =>
          rows.map((c) =>
            c.connector_id === connectorId
              ? {
                  ...c,
                  runtime_mode: nextMode,
                  runtime_config: {
                    ...c.runtime_config,
                    mode: nextMode,
                    desktop_mode: nextMode
                  }
                }
              : c
          ),
        { exact: true }
      ),
      patchCache<ConnectorInstallStatus>(
        qk.connectorInstallStatus(connectorId),
        (status) => ({
          ...status,
          mode: nextMode,
          runtime_config: {
            ...status.runtime_config,
            mode: nextMode,
            desktop_mode: nextMode
          }
        }),
        { exact: true }
      )
    ],
    errorTitle: t('settings.connectors.toast.modeFailed'),
    errorDetail: (err) => connectorErrorText(err, t),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.connectorTools(connectorId) })
      void qc.invalidateQueries({ queryKey: qk.connectorSystemPermissions() })
    }
  })

  function handleSelectMode(nextMode: ManagedDesktopMode): void {
    if (isWeb || nextMode === currentMode || !api.connector.setRuntimeOptions) return
    writeDesktopMode.mutate(nextMode)
  }

  return (
    <section aria-label={t('settings.connectors.managed.desktopModeTitle')} className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-body font-semibold text-ink-fg">
            {t('settings.connectors.managed.desktopModeTitle')}
          </h3>
          <p className="text-aux text-ink-fg-2">
            {t('settings.connectors.managed.desktopModeHelper')}
          </p>
        </div>
        {isWeb ? (
          <span className="text-aux text-ink-fg-2">
            {t('settings.connectors.managed.webDisabledShort')}
          </span>
        ) : null}
      </div>

      <RadioGroup
        className="mt-1 gap-0 divide-y divide-[var(--hairline)]"
        aria-label={t('settings.connectors.managed.desktopModeTitle')}
        value={currentMode}
        onValueChange={(mode) => handleSelectMode(mode as ManagedDesktopMode)}
      >
        {modes.map((mode) => (
          <ModeOption
            key={mode}
            value={mode}
            active={currentMode === mode}
            tabStop={currentMode === mode || !modes.includes(currentMode)}
            isWeb={isWeb}
            title={t(`settings.connectors.managed.desktopModes.${mode}.title`)}
            description={t(`settings.connectors.managed.desktopModes.${mode}.desc`)}
            recommended={mode === 'cua_driver'}
          />
        ))}
      </RadioGroup>
    </section>
  )
}

/** `desktop_use` macOS TCC 权限实时诊断与一键直达 System Settings 面板。 */
export function ManagedSystemPermissionsSection({
  isWeb,
  preferBackend = false
}: {
  isWeb: boolean
  preferBackend?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const [openingKind, setOpeningKind] = React.useState<SystemPermissionKind | null>(null)
  const [requestingKind, setRequestingKind] = React.useState<SystemPermissionKind | null>(null)

  const permsQuery = useQuery<SystemPermissionsStatus>({
    queryKey: [...qk.connectorSystemPermissions(), preferBackend ? 'backend' : 'ipc'],
    queryFn: () => fetchSystemPermissions(api.connector, { preferBackend }),
    enabled: !isWeb,
    staleTime: 10_000,
    retry: false
  })

  async function handleOpenPane(kind: SystemPermissionKind): Promise<void> {
    if (isWeb || openingKind !== null || requestingKind !== null) return
    setOpeningKind(kind)
    try {
      await openSystemPermissionPane(api.connector, kind)
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.toast.openPermissionFailed'), err, t)
    } finally {
      setOpeningKind(null)
    }
  }

  async function handleRequestPermission(kind: SystemPermissionKind): Promise<void> {
    if (isWeb || openingKind !== null || requestingKind !== null) return
    setRequestingKind(kind)
    try {
      await requestSystemPermission(api.connector, kind)
      await permsQuery.refetch()
    } catch (err) {
      toastConnectorFailure(t('settings.connectors.toast.requestPermissionFailed'), err, t)
    } finally {
      setRequestingKind(null)
    }
  }

  const rows: {
    kind: SystemPermissionKind
    titleKey: string
    descKey: string
    state: SystemPermissionState
  }[] = [
    {
      kind: 'accessibility',
      titleKey: 'settings.connectors.managed.tccAccessibility',
      descKey: 'settings.connectors.managed.tccAccessibilityDesc',
      state: normalizePermissionState(permsQuery.data?.accessibility)
    },
    {
      kind: 'screen_recording',
      titleKey: 'settings.connectors.managed.tccScreenRecording',
      descKey: 'settings.connectors.managed.tccScreenRecordingDesc',
      state: normalizePermissionState(permsQuery.data?.screen_recording)
    }
  ]

  return (
    <section aria-label={t('settings.connectors.managed.tccTitle')} className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-body font-semibold text-ink-fg">
            {t('settings.connectors.managed.tccTitle')}
          </h3>
          <p className="text-aux text-ink-fg-2">{t('settings.connectors.managed.tccSubtitle')}</p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          type="button"
          pending={permsQuery.isFetching}
          disabled={isWeb}
          onClick={() => void permsQuery.refetch()}
        >
          <RefreshCwIcon size={14} />
          {t('settings.connectors.managed.tccRefresh')}
        </Button>
      </div>

      {isWeb ? (
        <p className="mt-2 text-aux text-ink-fg-2">
          {t('settings.connectors.managed.tccWebDisabled')}
        </p>
      ) : permsQuery.isError ? (
        <div className="mt-2">
          <LoadFailure
            title={t('settings.connectors.toast.permissionReadFailed')}
            error={permsQuery.error}
            onReload={() => void permsQuery.refetch()}
          />
        </div>
      ) : (
        <div className="mt-1 divide-y divide-[var(--hairline)]">
          {rows.map((row) => {
            const checking = permsQuery.isLoading && !permsQuery.data
            const busy = openingKind !== null || requestingKind !== null
            const requesting = requestingKind === row.kind
            const opening = openingKind === row.kind
            return (
              <div
                key={row.kind}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body text-ink-fg">{t(row.titleKey)}</span>
                    <StatusText tone={checking ? 'neutral' : TCC_TONE[row.state]}>
                      {checking
                        ? t('settings.connectors.managed.tccChecking')
                        : t(`settings.connectors.managed.tccState.${row.state}`)}
                    </StatusText>
                  </div>
                  <p className="text-aux text-ink-fg-2">{t(row.descKey)}</p>
                </div>
                {row.state !== 'unsupported' ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {row.state !== 'granted' ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        pending={requesting}
                        disabled={busy && !requesting}
                        onClick={() => void handleRequestPermission(row.kind)}
                      >
                        <ShieldCheckIcon size={14} />
                        {t('settings.connectors.managed.tccRequestPrompt')}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      type="button"
                      pending={opening}
                      disabled={busy && !opening}
                      onClick={() => void handleOpenPane(row.kind)}
                    >
                      <ExternalLink />
                      {t('settings.connectors.managed.tccOpenSettings')}
                    </Button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
