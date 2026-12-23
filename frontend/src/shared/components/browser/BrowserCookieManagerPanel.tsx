import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ChromeCookieDomainSummary,
  ChromeProfileSummary,
  ManagedCookieDomainSummary
} from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import {
  DownloadIcon,
  Globe,
  Loader2,
  RefreshCwIcon,
  SearchIcon,
  Trash2,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { StatusText } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

const SPIN = 'animate-spin motion-reduce:animate-none'
const ROW =
  'flex min-h-10 items-center gap-2.5 border-b border-[var(--hairline)] text-aux last:border-b-0'

function IconButton({
  label,
  ariaLabel = label,
  className,
  children,
  ...props
}: {
  label: string
  /** 读屏名字要比悬停提示多说一点时传，例如带上是哪个网站。 */
  ariaLabel?: string
  className?: string
  disabled?: boolean
  onClick(): void
  children: React.ReactNode
}): React.ReactElement {
  return (
    <HoverTip asChild text={label}>
      <button
        type="button"
        aria-label={ariaLabel}
        className={cn(
          'grid size-7 shrink-0 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2',
          'transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:opacity-50',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
          className
        )}
        {...props}
      >
        {children}
      </button>
    </HoverTip>
  )
}

function SearchField({
  value,
  onChange,
  placeholder
}: {
  value: string
  onChange(next: string): void
  placeholder: string
}): React.ReactElement {
  return (
    <div className="relative min-w-[140px] flex-1">
      <SearchIcon
        size={15}
        active={false}
        className="pointer-events-none absolute inset-y-0 left-2.5 my-auto text-ink-fg-2"
      />
      <Input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="pl-8"
      />
    </div>
  )
}

function Domain({ children }: { children: string }): React.ReactElement {
  return (
    <span className="min-w-0 flex-1 truncate text-ink-fg" title={children}>
      {children}
    </span>
  )
}

function Loading({ label }: { label: string }): React.ReactElement {
  return (
    <div className="flex items-center justify-center gap-2 py-8 text-aux text-ink-fg-2">
      <Loader2 size={15} className={SPIN} aria-hidden />
      {label}
    </div>
  )
}

export interface BrowserCookieManagerPanelProps {
  readonly initialTab?: 'stored' | 'import'
  readonly compact?: boolean
  readonly onClose?: () => void
  readonly onImported?: () => void
}

export function BrowserCookieManagerPanel({
  initialTab = 'stored',
  compact = false,
  onClose,
  onImported
}: BrowserCookieManagerPanelProps): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()

  const [activeTab, setActiveTab] = useState<'stored' | 'import'>(initialTab)
  const [storedDomains, setStoredDomains] = useState<ManagedCookieDomainSummary[]>([])
  const [storedLoading, setStoredLoading] = useState(
    () => initialTab === 'stored' && typeof mailApi.connector.managedCookieDomains === 'function'
  )
  const [storedError, setStoredError] = useState<unknown>(null)
  const [storedSearch, setStoredSearch] = useState('')
  const [clearing, setClearing] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  /** 确认框要清除的站点，null = 全部。关掉后留着，退场时文案不会变。 */
  const [confirmDomain, setConfirmDomain] = useState<string | null>(null)
  const askClear = (domain: string | null): void => {
    setConfirmDomain(domain)
    setConfirmOpen(true)
  }

  const [profiles, setProfiles] = useState<ChromeProfileSummary[]>([])
  const [selectedProfileId, setSelectedProfileId] = useState('Default')
  const [chromeDomains, setChromeDomains] = useState<ChromeCookieDomainSummary[]>([])
  const [chromeLoading, setChromeLoading] = useState(
    () => initialTab === 'import' && typeof mailApi.connector.chromeCookieDomains === 'function'
  )
  const [chromeError, setChromeError] = useState<unknown>(null)
  const [importSearch, setImportSearch] = useState('')
  const [selectedDomains, setSelectedDomains] = useState<Set<string>>(() => new Set())
  const [importing, setImporting] = useState(false)

  const touchedProfileRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadStoredDomains = useCallback(async (): Promise<void> => {
    const fn = mailApi.connector.managedCookieDomains
    if (!fn) return
    setStoredLoading(true)
    setStoredError(null)
    try {
      const res = await fn()
      if (!mountedRef.current) return
      setStoredDomains(res.domains ?? [])
    } catch (err) {
      if (!mountedRef.current) return
      setStoredError(err)
    } finally {
      if (mountedRef.current) setStoredLoading(false)
    }
  }, [mailApi.connector.managedCookieDomains])

  const loadChromeDomains = useCallback(
    async (profileId: string): Promise<void> => {
      const fn = mailApi.connector.chromeCookieDomains
      if (!fn) return
      setChromeLoading(true)
      setChromeError(null)
      try {
        const res = await fn(profileId)
        if (!mountedRef.current) return
        const nextDomains = res.domains ?? []
        setChromeDomains(nextDomains)
        if (touchedProfileRef.current !== profileId) {
          setSelectedDomains(new Set(nextDomains.filter((d) => !d.sensitive).map((d) => d.domain)))
        }
      } catch (err) {
        if (!mountedRef.current) return
        setChromeError(err)
        setChromeDomains([])
      } finally {
        if (mountedRef.current) setChromeLoading(false)
      }
    },
    [mailApi.connector.chromeCookieDomains]
  )

  useEffect(() => {
    let active = true
    if (activeTab === 'stored') {
      const fn = mailApi.connector.managedCookieDomains
      if (!fn) return undefined
      void fn()
        .then((res) => {
          if (!active || !mountedRef.current) return
          setStoredDomains(res.domains ?? [])
          setStoredError(null)
        })
        .catch((err) => {
          if (active && mountedRef.current) setStoredError(err)
        })
        .finally(() => {
          if (active && mountedRef.current) setStoredLoading(false)
        })
      return () => {
        active = false
      }
    }
    const profilesFn = mailApi.connector.chromeProfiles
    if (profilesFn) {
      void profilesFn()
        .then((res) => {
          if (!active || !mountedRef.current) return
          const list = res.profiles ?? []
          setProfiles(list)
          if (list.length > 0 && !list.some((p) => p.profile_id === selectedProfileId)) {
            setSelectedProfileId(list[0].profile_id)
          }
        })
        .catch(() => {
          /* ignore profile discovery failure; falls back to Default */
        })
    }
    const domainsFn = mailApi.connector.chromeCookieDomains
    if (domainsFn) {
      void domainsFn(selectedProfileId)
        .then((res) => {
          if (!active || !mountedRef.current) return
          const nextDomains = res.domains ?? []
          setChromeDomains(nextDomains)
          setChromeError(null)
          if (touchedProfileRef.current !== selectedProfileId) {
            setSelectedDomains(
              new Set(nextDomains.filter((d) => !d.sensitive).map((d) => d.domain))
            )
          }
        })
        .catch((err) => {
          if (!active || !mountedRef.current) return
          setChromeError(err)
          setChromeDomains([])
        })
        .finally(() => {
          if (active && mountedRef.current) setChromeLoading(false)
        })
    }
    return () => {
      active = false
    }
  }, [
    activeTab,
    mailApi.connector.chromeCookieDomains,
    mailApi.connector.chromeProfiles,
    mailApi.connector.managedCookieDomains,
    selectedProfileId
  ])

  const filteredStored = useMemo(() => {
    const q = storedSearch.trim().toLowerCase()
    if (!q) return storedDomains
    return storedDomains.filter((d) => d.domain.toLowerCase().includes(q))
  }, [storedDomains, storedSearch])

  const filteredChrome = useMemo(() => {
    const q = importSearch.trim().toLowerCase()
    if (!q) return chromeDomains
    return chromeDomains.filter((d) => d.domain.toLowerCase().includes(q))
  }, [chromeDomains, importSearch])

  const handleToggleDomain = (domain: string): void => {
    touchedProfileRef.current = selectedProfileId
    setSelectedDomains((prev) => {
      const next = new Set(prev)
      if (next.has(domain)) next.delete(domain)
      else next.add(domain)
      return next
    })
  }

  const handleSelectNonSensitive = (): void => {
    touchedProfileRef.current = selectedProfileId
    setSelectedDomains(new Set(chromeDomains.filter((d) => !d.sensitive).map((d) => d.domain)))
  }

  const handleSelectAll = (): void => {
    touchedProfileRef.current = selectedProfileId
    setSelectedDomains(new Set(chromeDomains.map((d) => d.domain)))
  }

  const handleClearSelection = (): void => {
    touchedProfileRef.current = selectedProfileId
    setSelectedDomains(new Set())
  }

  const handleImportSelected = async (): Promise<void> => {
    const fn = mailApi.connector.importChromeCookies
    if (!fn || importing || selectedDomains.size === 0) return
    setImporting(true)
    try {
      const res = await fn({
        profile_id: selectedProfileId,
        domain_filters: Array.from(selectedDomains)
      })
      toastSuccess(
        t('settings.connectors.managed.importChromeDone', {
          count: res.imported,
          profile: res.profile_id
        })
      )
      onImported?.()
      setActiveTab('stored')
      await loadStoredDomains()
    } catch (error) {
      toastFailure({ title: t('settings.connectors.managed.importChromeFailed'), error, t })
    } finally {
      if (mountedRef.current) setImporting(false)
    }
  }

  const handleClear = async (domain: string | null): Promise<void> => {
    const fn = mailApi.connector.clearManagedCookies
    if (!fn || clearing) return
    setClearing(true)
    try {
      const { cleared } = await fn(domain === null ? {} : { domain })
      toastSuccess(
        domain === null
          ? t('browserPane.cookieManager.clearedAll', { count: cleared })
          : t('browserPane.cookieManager.clearedDomain', { domain, count: cleared })
      )
      onImported?.()
      if (mountedRef.current) await loadStoredDomains()
    } catch (error) {
      toastFailure({ title: t('browserPane.actionFailed'), error, t })
    } finally {
      if (mountedRef.current) {
        setClearing(false)
        setConfirmOpen(false)
      }
    }
  }

  const showStored = (): void => {
    if (mailApi.connector.managedCookieDomains) setStoredLoading(true)
    setStoredError(null)
    setActiveTab('stored')
  }
  const showImport = (): void => {
    if (mailApi.connector.chromeCookieDomains) setChromeLoading(true)
    setChromeError(null)
    setActiveTab('import')
  }

  const canImportSelected =
    selectedDomains.size > 0 &&
    !importing &&
    typeof mailApi.connector.importChromeCookies === 'function'

  return (
    <div
      data-testid="browser-cookie-manager"
      className={cn(
        'flex min-h-0 flex-col text-ink-fg',
        compact ? 'rounded-[var(--r-card)] border border-[var(--hairline)]' : 'h-full'
      )}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <h3 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
          {t('browserPane.cookieManager.title')}
        </h3>
        <SegmentedControl<'stored' | 'import'>
          value={activeTab}
          onChange={(next) => {
            if (next === activeTab) return
            if (next === 'stored') showStored()
            else showImport()
          }}
          ariaLabel={t('browserPane.cookieManager.title')}
          options={[
            { value: 'stored', label: t('browserPane.cookieManager.storedTab') },
            { value: 'import', label: t('browserPane.cookieManager.importTab') }
          ]}
        />
        {onClose && (
          <IconButton label={t('browserPane.cookieManager.close')} onClick={onClose}>
            <X size={15} strokeWidth={2} />
          </IconButton>
        )}
      </div>

      {activeTab === 'stored' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-1 px-3 pb-2">
            <SearchField
              value={storedSearch}
              onChange={setStoredSearch}
              placeholder={t('browserPane.cookieManager.searchStoredPlaceholder')}
            />
            <IconButton
              label={t('browserPane.cookieManager.refresh')}
              disabled={storedLoading}
              onClick={() => void loadStoredDomains()}
            >
              <RefreshCwIcon size={15} className={cn(storedLoading && SPIN)} />
            </IconButton>
          </div>

          <div
            className={cn(
              'min-h-0 flex-1 overflow-y-auto px-3 scrollbar-thin',
              compact && 'max-h-[260px]'
            )}
          >
            {storedLoading && storedDomains.length === 0 ? (
              <Loading label={t('common.loading')} />
            ) : storedError !== null ? (
              <QueryErrorState
                title={t('browserPane.cookieManager.storedLoadFailed')}
                error={storedError}
                retrying={storedLoading}
                onRetry={() => void loadStoredDomains()}
              />
            ) : storedDomains.length === 0 ? (
              <EmptyState
                icon={<Globe size={20} strokeWidth={1.75} />}
                title={t('browserPane.cookieManager.emptyStored')}
                action={
                  <Button size="sm" onClick={showImport}>
                    <DownloadIcon size={16} />
                    {t('browserPane.cookieManager.goImport')}
                  </Button>
                }
              />
            ) : filteredStored.length === 0 ? (
              <EmptyState title={t('browserPane.cookieManager.noMatch')} />
            ) : (
              <ul>
                {filteredStored.map((item) => (
                  <li key={item.domain} className={ROW}>
                    <Domain>{item.domain}</Domain>
                    <span className="shrink-0 tabular-nums text-ink-fg-2">
                      {t('browserPane.cookieManager.cookieCount', { count: item.count })}
                    </span>
                    {typeof mailApi.connector.clearManagedCookies === 'function' && (
                      <IconButton
                        label={t('browserPane.cookieManager.clearDomain')}
                        ariaLabel={`${t('browserPane.cookieManager.clearDomain')} ${item.domain}`}
                        disabled={clearing}
                        onClick={() => askClear(item.domain)}
                        className="-mr-1.5"
                      >
                        <Trash2 size={15} strokeWidth={1.75} />
                      </IconButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 一条都没有时，正文中间已经有「从 Chrome 导入」。 */}
          {(storedDomains.length > 0 || storedError !== null) && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--hairline)] px-3 py-2">
              <Button variant="secondary" size="sm" onClick={showImport}>
                <DownloadIcon size={16} />
                {t('browserPane.cookieManager.goImport')}
              </Button>
              {storedDomains.length > 0 &&
                typeof mailApi.connector.clearManagedCookies === 'function' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={clearing}
                    onClick={() => askClear(null)}
                    className="text-fail hover:text-fail"
                  >
                    {t('browserPane.cookieManager.clearAll')}
                  </Button>
                )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-1 px-3 pb-2">
            <select
              aria-label={t('settings.connectors.managed.chromeProfileLabel')}
              value={selectedProfileId}
              disabled={importing}
              onChange={(e) => {
                touchedProfileRef.current = null
                if (mailApi.connector.chromeCookieDomains) setChromeLoading(true)
                setChromeError(null)
                setSelectedProfileId(e.target.value)
              }}
              className="input-surface mr-1 h-8 max-w-[180px] rounded-[var(--r-ctl)] border border-ink-border px-2 text-aux text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              {profiles.length > 0 ? (
                profiles.map((prof) => (
                  <option key={prof.profile_id} value={prof.profile_id}>
                    {prof.user_name
                      ? `${prof.name} (${prof.user_name})`
                      : `${prof.name} (${prof.profile_id})`}
                  </option>
                ))
              ) : (
                <option value="Default">Default</option>
              )}
            </select>
            <SearchField
              value={importSearch}
              onChange={setImportSearch}
              placeholder={t('browserPane.cookieManager.searchImportPlaceholder')}
            />
            <IconButton
              label={t('browserPane.cookieManager.refresh')}
              disabled={chromeLoading}
              onClick={() => void loadChromeDomains(selectedProfileId)}
            >
              <RefreshCwIcon size={15} className={cn(chromeLoading && SPIN)} />
            </IconButton>
          </div>

          {chromeDomains.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-[var(--hairline)] py-1 pl-3 pr-1">
              <span className="text-aux tabular-nums text-ink-fg-2">
                {t('browserPane.cookieManager.selectedCount', {
                  selected: selectedDomains.size,
                  total: chromeDomains.length
                })}
              </span>
              <div className="flex items-center">
                <Button variant="ghost" size="sm" onClick={handleSelectNonSensitive}>
                  {t('browserPane.cookieManager.selectNonSensitive')}
                </Button>
                <Button variant="ghost" size="sm" onClick={handleSelectAll}>
                  {t('browserPane.cookieManager.selectAll')}
                </Button>
                <Button variant="ghost" size="sm" onClick={handleClearSelection}>
                  {t('browserPane.cookieManager.clearSelection')}
                </Button>
              </div>
            </div>
          )}

          <div
            className={cn(
              'min-h-0 flex-1 overflow-y-auto px-3 scrollbar-thin',
              compact && 'max-h-[260px]'
            )}
          >
            {chromeLoading && chromeDomains.length === 0 ? (
              <Loading label={t('common.loading')} />
            ) : chromeError !== null ? (
              <QueryErrorState
                title={t('browserPane.cookieManager.chromeLoadFailed')}
                error={chromeError}
                retrying={chromeLoading}
                onRetry={() => void loadChromeDomains(selectedProfileId)}
              />
            ) : filteredChrome.length === 0 ? (
              <EmptyState
                title={t(
                  chromeDomains.length === 0
                    ? 'browserPane.cookieManager.emptyChromeDomains'
                    : 'browserPane.cookieManager.noMatch'
                )}
              />
            ) : (
              filteredChrome.map((item) => (
                <button
                  key={item.domain}
                  type="button"
                  role="checkbox"
                  aria-checked={selectedDomains.has(item.domain)}
                  onClick={() => handleToggleDomain(item.domain)}
                  className={cn(
                    ROW,
                    'w-full text-left transition-colors duration-fast hover:bg-ink-fg/[0.04]',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'
                  )}
                >
                  {/* 只是画出来的：勾选由整行这个按钮报给读屏。 */}
                  <span aria-hidden className="pointer-events-none inline-flex shrink-0">
                    <Checkbox
                      checked={selectedDomains.has(item.domain)}
                      onCheckedChange={() => {}}
                      tabIndex={-1}
                    />
                  </span>
                  <Domain>{item.domain}</Domain>
                  {item.sensitive && (
                    <StatusText tone="warn" className="shrink-0">
                      {t('browserPane.cookieManager.sensitiveBadge')}
                    </StatusText>
                  )}
                  <span className="shrink-0 tabular-nums text-ink-fg-2">
                    {t('browserPane.cookieManager.cookieCount', { count: item.count })}
                  </span>
                </button>
              ))
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end border-t border-[var(--hairline)] px-3 py-2">
            <Button
              size="sm"
              pending={importing}
              disabled={!canImportSelected}
              onClick={() => void handleImportSelected()}
            >
              {!importing && <DownloadIcon size={16} />}
              {importing
                ? t('browserPane.cookieManager.importing')
                : t('browserPane.cookieManager.importSelected', { count: selectedDomains.size })}
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={
          confirmDomain !== null
            ? t('browserPane.cookieManager.confirmDomainTitle', { domain: confirmDomain })
            : t('browserPane.cookieManager.confirmAllTitle')
        }
        description={
          confirmDomain !== null
            ? t('browserPane.cookieManager.confirmDomainBody')
            : t('browserPane.cookieManager.confirmAllBody')
        }
        confirmLabel={
          confirmDomain !== null
            ? t('browserPane.cookieManager.confirmDomain')
            : t('browserPane.cookieManager.confirmAll')
        }
        busy={clearing}
        onConfirm={() => void handleClear(confirmDomain)}
      />
    </div>
  )
}
