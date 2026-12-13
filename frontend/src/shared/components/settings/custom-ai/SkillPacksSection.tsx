// S2 W4b — Skill 安装（skill pack supply chain）subsection
//
// Two-phase install UI over the W2 Python endpoints: fetch → server-rendered
// preview (quarantine facts) → owner confirm (echoes packageHash + files; the
// backend re-hashes and 409s on TOCTOU). Per-pack management: write-only
// secrets (W3) + plaintext config.json + full-cleanup uninstall. Self-gates on
// /chat/config.skillInstallEnabled (MAILAGENT_OPENNESS_SKILL_INSTALL, default
// OFF) — flag-off renders nothing and the builtin SkillsSection is unchanged.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpCircle, Download, KeyRound, Loader2, Package, RefreshCw, Settings2, Trash2 } from 'lucide-react'

import { useMailApi } from '@shared/hooks/useMailApi'
import { toastSuccess } from '@shared/state/toast'
import { commitDeferredFor, deferCommit, useDeferredHidden } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { asWriteError, ignoreNotFound } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import type {
  SkillPackPreview,
  SkillSecretMeta,
  SkillSummary,
  SkillUpdateItem,
  SkillUpdatesResult
} from '@shared/api/types'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import { CopyDetailsButton, QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'

import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'
import { Section } from '../parts/Section'
import { fetchSkillInstallEnabled } from './shared'

/** Supply-chain confirm only ever writes these source types (URL/zip → 'skill_pack',
 *  local dir import → 'local_folder'); builtin / document / mcp rows are NOT packs. */
const PACK_SOURCE_TYPES = new Set(['skill_pack', 'local_folder'])

/** 技能包本身的问题，和通用错误说法对不上的那几类（src/skills 的 PackError）。 */
const PACK_ERROR_KEYS: Record<string, string> = {
  E_PACK_NO_MANIFEST: 'noManifest',
  E_PACK_BAD_MANIFEST: 'unreadable',
  E_PACK_BAD_ZIP: 'unreadable',
  E_PACK_BAD_ARCHIVE: 'unreadable',
  E_PACK_BOMB: 'tooLarge',
  E_PACK_TOO_LARGE: 'tooLarge',
  E_PACK_TOO_MANY_ENTRIES: 'tooLarge',
  E_PACK_SYMLINK: 'unsafe',
  E_PACK_UNSAFE_PATH: 'unsafe'
}

function packErrorDetail(error: unknown, t: TFunction): string | undefined {
  const key = PACK_ERROR_KEYS[asWriteError(error).code ?? '']
  return key ? t(`settings.skillPacks.errors.${key}`) : undefined
}

/** confirm 的 TOCTOU 拒绝（quarantine 内容在预览后被改动）→ 专用明示文案而非裸 toast。 */
function isHashMismatch(err: unknown): boolean {
  const e = err as { code?: unknown; httpStatus?: unknown }
  return e?.code === 'E_PACK_HASH_MISMATCH' || e?.httpStatus === 409
}

function formatIsoShort(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

function parseAvailableSkillsHint(err: unknown): string[] | null {
  const e = err as { code?: unknown; hint?: unknown }
  if (e?.code !== 'E_PACK_MULTIPLE_SKILLS' || typeof e?.hint !== 'string') return null
  const list = e.hint
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return list.length > 0 ? list : null
}

function sourceOriginLabel(skill: SkillSummary, t: TFunction): string {
  const uri = skill.sourceUri ?? ''
  if (uri.startsWith('github:')) return 'GitHub'
  if (uri.startsWith('npm:')) return 'npm'
  if (uri.startsWith('http://') || uri.startsWith('https://')) return t('settings.skillPacks.source.url')
  if (skill.sourceType === 'local_folder') return t('settings.skillPacks.source.local')
  return t('settings.skillPacks.source.pack')
}

/** 安装/更新对话框：输入步（URL/GitHub/npm 或本地路径）→ 预览步（服务端事实渲染）→ 确认落盘。 */
function SkillInstallDialog({
  open,
  initialPreview,
  onOpenChange,
  onInstalled
}: {
  open: boolean
  initialPreview?: SkillPackPreview | null
  onOpenChange: (open: boolean) => void
  onInstalled: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()

  const [source, setSource] = React.useState<'url' | 'local'>('url')
  const [inputValue, setInputValue] = React.useState('')
  const [fetching, setFetching] = React.useState(false)
  const [preview, setPreview] = React.useState<SkillPackPreview | null>(
    () => initialPreview ?? null
  )
  const [multipleSkills, setMultipleSkills] = React.useState<string[] | null>(null)
  const [confirming, setConfirming] = React.useState(false)
  const [staleError, setStaleError] = React.useState(false)

  function reset(): void {
    setSource('url')
    setInputValue('')
    setFetching(false)
    setPreview(null)
    setMultipleSkills(null)
    setConfirming(false)
    setStaleError(false)
  }

  function handleOpenChange(next: boolean): void {
    if (!next) reset()
    onOpenChange(next)
  }

  async function handleFetch(skillName?: string): Promise<void> {
    const value = inputValue.trim()
    if (!value) return
    setFetching(true)
    setStaleError(false)
    if (!skillName) setMultipleSkills(null)
    try {
      const p = await api.chat.fetchSkillPack(
        source === 'url'
          ? { sourceUrl: value, ...(skillName ? { skillName } : {}) }
          : { localPath: value, ...(skillName ? { skillName } : {}) }
      )
      setMultipleSkills(null)
      setPreview(p)
    } catch (err) {
      const choices = parseAvailableSkillsHint(err)
      if (choices) {
        setMultipleSkills(choices)
      } else {
        toastFailure({
          title: t('settings.skillPacks.dialog.fetchFailed'),
          error: err,
          t,
          detail: packErrorDetail(err, t)
        })
      }
    } finally {
      setFetching(false)
    }
  }

  async function handleConfirm(): Promise<void> {
    if (!preview) return
    setConfirming(true)
    try {
      // 透传 preview 的 packageHash + files（owner 批准的事实）；后端重算 hash 比对，
      // 预览后被改动 → 409 E_PACK_HASH_MISMATCH（下面明示并要求重新 fetch）。
      const result = await api.chat.confirmSkillPack({
        quarantineId: preview.quarantineId,
        expectedPackageHash: preview.packageHash,
        expectedFiles: preview.files
      })
      toastSuccess(
        t('settings.skillPacks.dialog.installed', {
          name: preview.manifest.title || preview.manifest.name || result.name
        }),
        preview.secretNames.length > 0
          ? t('settings.skillPacks.dialog.installedSecretsHint', {
              count: preview.secretNames.length,
              names: preview.secretNames.join('、')
            })
          : undefined
      )
      onInstalled()
      handleOpenChange(false)
    } catch (err) {
      if (isHashMismatch(err)) {
        // TOCTOU：quarantine 在预览→确认之间被改动。丢弃旧预览，要求重新 fetch。
        setStaleError(true)
        setPreview(null)
      } else {
        toastFailure({
          title: t('settings.skillPacks.dialog.installFailed'),
          error: err,
          t,
          detail: packErrorDetail(err, t)
        })
      }
    } finally {
      setConfirming(false)
    }
  }

  const fileEntries = preview ? Object.entries(preview.files) : []

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        dismiss={{
          dirty:
            fetching ||
            confirming ||
            inputValue.trim() !== '' ||
            preview !== (initialPreview ?? null)
        }}
        className="max-w-xl max-h-[85vh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>
            {preview?.isUpgrade
              ? t('settings.skillPacks.dialog.upgradeTitle', {
                  name: preview.manifest.title ?? preview.manifest.name ?? ''
                })
              : t('settings.skillPacks.dialog.title')}
          </DialogTitle>
          <DialogDescription>{t('settings.skillPacks.dialog.desc')}</DialogDescription>
        </DialogHeader>

        {staleError && (
          <div className="rounded-md border border-fail/30 bg-fail/10 px-2.5 py-1.5 text-aux text-fail">
            {t('settings.skillPacks.dialog.staleError')}
          </div>
        )}

        {!preview ? (
          <div className="space-y-3">
            <div className="flex items-center gap-1 rounded-md border border-ink-border-soft p-0.5 w-fit">
              {(
                [
                  ['url', t('settings.skillPacks.dialog.sourceRemote')],
                  ['local', t('settings.skillPacks.dialog.sourceLocal')]
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => {
                    setSource(key)
                    setMultipleSkills(null)
                  }}
                  className={[
                    'px-2.5 py-1 rounded text-aux transition-colors duration-fast',
                    source === key
                      ? 'bg-ink-3 text-ink-fg font-medium'
                      : 'text-ink-fg-2 hover:text-ink-fg'
                  ].join(' ')}
                >
                  {label}
                </button>
              ))}
            </div>
            <Input
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value)
                if (multipleSkills) setMultipleSkills(null)
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing || fetching) return
                e.preventDefault()
                void handleFetch()
              }}
              aria-label={t(
                source === 'url'
                  ? 'settings.skillPacks.dialog.sourceRemote'
                  : 'settings.skillPacks.dialog.sourceLocal'
              )}
              placeholder={
                source === 'url'
                  ? t('settings.skillPacks.dialog.remotePlaceholder')
                  : t('settings.skillPacks.dialog.localPlaceholder')
              }
              spellCheck={false}
            />
            {source === 'url' && (
              <p className="text-aux text-ink-fg-3">
                {t('settings.skillPacks.dialog.remoteHelper')}
              </p>
            )}
            {multipleSkills && (
              <div className="rounded-md border border-ink-border-soft bg-ink-bg-2 p-2.5 space-y-2">
                <div className="text-aux text-ink-fg">
                  {t('settings.skillPacks.dialog.multipleSkillsPrompt')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {multipleSkills.map((name) => (
                    <Button
                      key={name}
                      size="sm"
                      variant="outline"
                      disabled={fetching}
                      onClick={() => void handleFetch(name)}
                    >
                      <span className="font-mono">{name}</span>
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <DialogFooter>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleFetch()}
                disabled={fetching || inputValue.trim() === ''}
              >
                {fetching ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {fetching
                  ? t('settings.skillPacks.dialog.fetching')
                  : t('settings.skillPacks.dialog.fetch')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-3">
            {preview.isUpgrade && (
              <div className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-aux text-ink-fg space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-warn">
                    {t('settings.skillPacks.dialog.upgradeSummary')}
                  </span>
                  <span className="font-mono text-micro text-ink-fg-2">
                    {`${preview.previousVersion ? `v${preview.previousVersion.replace(/^v/, '')}` : '—'} -> ${preview.manifest.version ? `v${preview.manifest.version.replace(/^v/, '')}` : '—'}`}
                  </span>
                </div>
                {preview.changedFiles && (
                  <div className="text-aux text-ink-fg-2">
                    {t('settings.skillPacks.dialog.upgradeFilesDelta', {
                      added: preview.changedFiles.added.length,
                      modified: preview.changedFiles.modified.length,
                      removed: preview.changedFiles.removed.length
                    })}
                  </div>
                )}
              </div>
            )}
            <div className="rounded-md border border-ink-border-soft divide-y divide-ink-border-soft text-aux">
              <div className="px-3 py-2 flex items-center gap-2">
                <Package className="size-3.5 shrink-0 text-ink-fg-2" />
                <span className="font-medium text-ink-fg">
                  {preview.manifest.title ??
                    preview.manifest.name ??
                    t('settings.skillPacks.dialog.unnamed')}
                </span>
                <span className="font-mono text-micro text-ink-fg-3">
                  {preview.manifest.name}
                  {preview.manifest.version ? ` · v${preview.manifest.version}` : ''}
                  {preview.manifest.type ? ` · ${preview.manifest.type}` : ''}
                </span>
              </div>
              {preview.manifest.description ? (
                <div className="px-3 py-2 text-ink-fg-2">{preview.manifest.description}</div>
              ) : null}
              <div className="px-3 py-2 space-y-1 text-aux">
                <div className="text-ink-fg-3">
                  {t('settings.skillPacks.dialog.source')}
                  <span className="font-mono break-all text-ink-fg-2">
                    {preview.sourceUri ?? '—'}
                  </span>
                </div>
                <div className="text-ink-fg-3">
                  {t('settings.skillPacks.dialog.packHash')}
                  <span className="font-mono break-all text-ink-fg-2" title={preview.packageHash}>
                    {preview.packageHash}
                  </span>
                </div>
                {preview.manifest.entryHint ? (
                  <div className="text-ink-fg-3">
                    {t('settings.skillPacks.dialog.entryHint')}
                    <span className="font-mono text-ink-fg-2">{preview.manifest.entryHint}</span>
                  </div>
                ) : null}
              </div>
              <div className="px-3 py-2">
                <div className="text-aux text-ink-fg-3 mb-1">
                  {t('settings.skillPacks.dialog.files', { count: fileEntries.length })}
                </div>
                <div className="max-h-28 overflow-auto rounded bg-ink-bg-2 p-1.5 font-mono text-micro text-ink-fg-2 space-y-0.5">
                  {fileEntries.map(([path, sha]) => (
                    <div key={path} className="flex justify-between gap-3">
                      <span className="break-all">{path}</span>
                      <span className="text-ink-fg-3 shrink-0" title={sha}>
                        {sha.slice(0, 12)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="px-3 py-2">
                <div className="text-aux text-ink-fg-3 mb-1">
                  {t('settings.skillPacks.dialog.declaredSecrets')}
                </div>
                {preview.secretNames.length === 0 ? (
                  <span className="text-aux text-ink-fg-3 italic">
                    {t('settings.skillPacks.dialog.none')}
                  </span>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {preview.secretNames.map((n) => (
                      <span
                        key={n}
                        className="inline-flex items-center gap-1 rounded-full bg-ink-4 border border-ink-border px-1.5 py-0.5 font-mono text-micro text-ink-fg-2"
                      >
                        <KeyRound className="size-2.5" />
                        {n}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="px-3 py-2">
                <div className="text-aux text-ink-fg-3 mb-1">
                  {t('settings.skillPacks.dialog.skillMdExcerpt')}
                </div>
                {/* 第三方 untrusted 文本：纯文本 <pre> 展示，绝不渲染 markdown/HTML。
                    节选可能含 CJK → text-aux（no-cjk-in-mono-size 铁律）。 */}
                <pre className="max-h-40 overflow-auto rounded bg-ink-bg-2 p-2 font-mono text-aux text-ink-fg-2 whitespace-pre-wrap break-all leading-snug">
                  {preview.skillMdExcerpt.trim() !== '' ? (
                    preview.skillMdExcerpt
                  ) : (
                    <span className="italic text-ink-fg-3">
                      {t('settings.skillPacks.dialog.empty')}
                    </span>
                  )}
                </pre>
              </div>
            </div>
            <DialogFooter>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setPreview(null)}
                disabled={confirming}
              >
                {t('settings.skillPacks.dialog.back')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleConfirm()}
                disabled={confirming}
              >
                {confirming ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {confirming
                  ? t('settings.skillPacks.dialog.confirming')
                  : preview.isUpgrade
                    ? t('settings.skillPacks.dialog.confirmUpgrade')
                    : t('settings.skillPacks.dialog.confirm')}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** config.json 简单 JSON 文本编辑器（挂载时以 initial 一次性初始化，免同步 effect）。 */
function SkillConfigEditor({
  name,
  initial,
  onSaved
}: {
  name: string
  initial: string
  onSaved: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const [draft, setDraft] = React.useState(initial)
  const [jsonError, setJsonError] = React.useState<string | null>(null)
  // 解析器原文（含出错位置）只进「复制详情」。
  const [jsonErrorDetail, setJsonErrorDetail] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [saveStatus, setSaveStatus] = useSaveStatus()

  async function handleSave(): Promise<void> {
    let parsed: unknown
    try {
      parsed = JSON.parse(draft)
    } catch (err) {
      setJsonError(t('settings.skillPacks.config.jsonParseError'))
      setJsonErrorDetail(describeError(err, t).details)
      return
    }
    setJsonErrorDetail('')
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError(t('settings.skillPacks.config.mustBeObject'))
      return
    }
    setJsonError(null)
    setSaving(true)
    setSaveStatus('saving')
    try {
      await api.chat.putSkillConfig(name, parsed as Record<string, unknown>)
      setSaveStatus('saved')
      onSaved()
    } catch (err) {
      setSaveStatus('failed')
      toastFailure({ title: t('settings.skillPacks.config.saveFailed', { name }), error: err, t })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={5}
        spellCheck={false}
        className={[
          'w-full resize-y rounded-md border bg-ink-2 px-3 py-2',
          'font-mono text-aux text-ink-fg placeholder:text-ink-fg-3',
          'transition-colors duration-fast',
          'focus:outline-none focus:ring-2 focus:ring-coral/70 focus:border-coral/60',
          jsonError ? 'border-fail/50' : 'border-ink-border'
        ].join(' ')}
      />
      {jsonError && (
        <div className="flex flex-wrap items-center gap-2 text-aux text-fail">
          <span>{jsonError}</span>
          {jsonErrorDetail !== '' && <CopyDetailsButton details={jsonErrorDetail} />}
        </div>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void handleSave()} disabled={saving}>
          {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          {saving ? t('settings.skillPacks.config.saving') : t('settings.skillPacks.config.save')}
        </Button>
        <SavedIndicator status={saveStatus} />
      </div>
    </div>
  )
}

/** 还在撤销窗口里的技能密钥删除。 */
const SKILL_SECRET_HIDE_SCOPE = 'skill-secret'

function skillSecretHideId(skillName: string, secretName: string): string {
  return `${skillName}/${secretName}`
}

/** 单条已存密钥行：名 + 更新时间 + write-only 替换输入（PUT 后清空，永不回显值）+ 删除。 */
function SkillSecretRow({
  skillName,
  secret,
  onChanged
}: {
  skillName: string
  secret: SkillSecretMeta
  onChanged: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const [value, setValue] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [saveStatus, setSaveStatus] = useSaveStatus()

  async function handleReplace(): Promise<void> {
    if (value === '') return
    setBusy(true)
    setSaveStatus('saving')
    try {
      await api.chat.putSkillSecret(skillName, secret.name, value)
      setValue('') // write-only：保存即清空输入，永不回显
      setSaveStatus('saved')
      onChanged()
    } catch (err) {
      setSaveStatus('failed')
      toastFailure({
        title: t('settings.skillPacks.secret.updateFailed', { name: secret.name }),
        error: err,
        t
      })
    } finally {
      setBusy(false)
    }
  }

  function handleDelete(): void {
    deferCommit({
      title: t('settings.skillPacks.secret.deleted', { name: secret.name }),
      hide: { scope: SKILL_SECRET_HIDE_SCOPE, ids: [skillSecretHideId(skillName, secret.name)] },
      commit: async () => {
        await ignoreNotFound(api.chat.deleteSkillSecret(skillName, secret.name))
        await qc.invalidateQueries({ queryKey: qk.skillSecrets(skillName) })
      },
      onError: (error) =>
        toastFailure({
          title: t('settings.skillPacks.secret.deleteFailed', { name: secret.name }),
          error,
          t
        })
    })
  }

  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <div className="font-mono text-micro text-ink-fg break-all">{secret.name}</div>
        <div className="text-aux text-ink-fg-3">
          {t('settings.skillPacks.secret.set', { time: formatIsoShort(secret.updatedAt) })}
        </div>
      </div>
      <Input
        type="password"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t('settings.skillPacks.secret.replacePlaceholder')}
        aria-label={t('settings.skillPacks.secret.replaceAria', { name: secret.name })}
        autoComplete="new-password"
        spellCheck={false}
        className="h-7 w-40 text-aux"
      />
      <Button
        size="sm"
        variant="ghost"
        onClick={() => void handleReplace()}
        disabled={busy || value === ''}
      >
        {t('settings.skillPacks.secret.save')}
      </Button>
      <SavedIndicator status={saveStatus} />
      <Button
        size="sm"
        variant="ghost"
        onClick={handleDelete}
        disabled={busy}
        aria-label={t('settings.skillPacks.secret.deleteAria', { name: secret.name })}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  )
}

/** 一个已安装 pack 行：标题 + 来源/版本 badge + 更新提醒 + 「配置」抽屉 + 卸载确认。 */
function PackRow({
  skill,
  updateInfo,
  preparingUpdate,
  onPrepareUpdate,
  onChanged
}: {
  skill: SkillSummary
  updateInfo?: SkillUpdateItem | null
  preparingUpdate?: boolean
  onPrepareUpdate?: (name: string) => void
  onChanged: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()

  const [panel, setPanel] = React.useState<'none' | 'config' | 'uninstall'>('none')
  const [newName, setNewName] = React.useState('')
  const [newValue, setNewValue] = React.useState('')
  const [addingSecret, setAddingSecret] = React.useState(false)
  const [addStatus, setAddStatus] = useSaveStatus()
  const [uninstalling, setUninstalling] = React.useState(false)

  // 配置抽屉与卸载确认共用：已存密钥 meta（只名 + 时间，永无值）。
  const secretsQ = useQuery<SkillSecretMeta[]>({
    queryKey: qk.skillSecrets(skill.name),
    queryFn: () => api.chat.listSkillSecretMeta(skill.name),
    enabled: panel !== 'none'
  })
  const storedSecrets = secretsQ.data
  const deletingSecrets = useDeferredHidden(SKILL_SECRET_HIDE_SCOPE)
  const secrets = storedSecrets?.filter(
    (s) => !deletingSecrets.has(skillSecretHideId(skill.name, s.name))
  )

  const configQ = useQuery<Record<string, unknown>>({
    queryKey: qk.skillConfig(skill.name),
    queryFn: () => api.chat.getSkillConfig(skill.name),
    enabled: panel === 'config',
    retry: false
  })

  const refetchSecrets = (): void => {
    void qc.invalidateQueries({ queryKey: qk.skillSecrets(skill.name) })
  }

  async function handleAddSecret(): Promise<void> {
    const name = newName.trim()
    if (name === '' || newValue === '') return
    setAddingSecret(true)
    setAddStatus('saving')
    try {
      // 刚删掉的同名密钥还在撤销窗口里：先真正删掉，不然到期时会把新存的一起删掉。
      await commitDeferredFor(SKILL_SECRET_HIDE_SCOPE, skillSecretHideId(skill.name, name))
      // secret 名合法性（env-regex + reserved deny）由后端校验；非法名 → E_INVALID_ARG toast。
      await api.chat.putSkillSecret(skill.name, name, newValue)
      setNewName('')
      setNewValue('') // write-only：保存即清空
      setAddStatus('saved')
      refetchSecrets()
    } catch (err) {
      setAddStatus('failed')
      toastFailure({ title: t('settings.skillPacks.secret.addFailed', { name }), error: err, t })
    } finally {
      setAddingSecret(false)
    }
  }

  async function handleUninstall(): Promise<void> {
    setUninstalling(true)
    try {
      // 全清端点（行 + 目录 + 密钥），绝不走旧 DELETE /agent/skills/{name}。
      await api.chat.uninstallSkillPack(skill.name)
      toastSuccess(t('settings.skillPacks.pack.uninstalled', { name: skill.title || skill.name }))
      onChanged()
    } catch (err) {
      toastFailure({
        title: t('settings.skillPacks.pack.uninstallFailed', { name: skill.title }),
        error: err,
        t
      })
    } finally {
      setUninstalling(false)
    }
  }

  return (
    <div className="px-4 py-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Package className="size-3.5 shrink-0 text-ink-fg-2" />
        <div className="min-w-0 flex-1">
          <span className="text-aux font-medium text-ink-fg">{skill.title}</span>
          <span className="ml-2 font-mono text-micro text-ink-fg-3">{skill.name}</span>
        </div>
        <span className="inline-flex items-center rounded-full bg-ink-4 border border-ink-border px-1.5 py-0.5 text-aux leading-none text-ink-fg-2 shrink-0">
          {sourceOriginLabel(skill, t)}
        </span>
        {skill.version ? (
          <span className="font-mono text-micro text-ink-fg-3 shrink-0">
            {`v${skill.version.replace(/^v/, '')}`}
          </span>
        ) : null}
        {updateInfo?.updateAvailable ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-warn/40 bg-warn/10 px-2 py-0.5 text-aux text-warn shrink-0">
            <ArrowUpCircle className="size-3 shrink-0" />
            <span>{t('settings.skillPacks.updates.badge')}</span>
            {updateInfo.latestVersion ? (
              <span className="font-mono text-micro">
                {`-> v${updateInfo.latestVersion.replace(/^v/, '')}`}
              </span>
            ) : updateInfo.latestRef ? (
              <span className="font-mono text-micro">{updateInfo.latestRef}</span>
            ) : null}
          </span>
        ) : null}
        {updateInfo?.updateAvailable && updateInfo.canAutoUpdate && onPrepareUpdate ? (
          <Button
            size="sm"
            variant="outline"
            disabled={preparingUpdate}
            onClick={() => onPrepareUpdate(skill.name)}
          >
            {preparingUpdate ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
            {t('settings.skillPacks.updates.updateButton')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setPanel(panel === 'config' ? 'none' : 'config')}
          aria-label={t('settings.skillPacks.pack.configAria', { name: skill.title || skill.name })}
        >
          <Settings2 className="size-3.5" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setPanel(panel === 'uninstall' ? 'none' : 'uninstall')}
          aria-label={t('settings.skillPacks.pack.uninstallAria', { name: skill.title || skill.name })}
        >
          <Trash2 className="size-3.5 text-fail" />
        </Button>
      </div>

      {panel === 'uninstall' && (
        <div className="rounded-md border border-fail/30 bg-fail/10 px-3 py-2 space-y-2">
          <div className="text-aux text-fail">{t('settings.skillPacks.pack.uninstallWarning')}</div>
          <div className="text-aux text-ink-fg-2">
            {secretsQ.isError ? (
              <QueryErrorState
                title={t('chat.skillUninstallCard.secretsLoadError')}
                error={secretsQ.error}
                retrying={secretsQ.isFetching}
                onRetry={() => void secretsQ.refetch()}
                className="py-3"
              />
            ) : secretsQ.isPending || secrets === undefined ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="size-3 animate-spin" />
                {t('settings.skillPacks.pack.loadingSecrets')}
              </span>
            ) : secrets.length === 0 ? (
              t('settings.skillPacks.pack.noSecrets')
            ) : (
              <span className="flex flex-wrap items-center gap-1.5">
                {t('settings.skillPacks.pack.willDeleteSecrets')}
                {secrets.map((s) => (
                  <span
                    key={s.name}
                    className="inline-flex items-center gap-1 rounded-full bg-ink-4 border border-ink-border px-1.5 py-0.5 font-mono text-micro text-ink-fg-2"
                  >
                    <KeyRound className="size-2.5" />
                    {s.name}
                  </span>
                ))}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="border-fail/50 text-fail hover:bg-fail/10"
              onClick={() => void handleUninstall()}
              disabled={uninstalling}
            >
              {uninstalling ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
              {uninstalling
                ? t('settings.skillPacks.pack.uninstalling')
                : t('settings.skillPacks.pack.confirmUninstall')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setPanel('none')}
              disabled={uninstalling}
            >
              {t('settings.skillPacks.pack.cancel')}
            </Button>
          </div>
        </div>
      )}

      {panel === 'config' && (
        <div className="rounded-md border border-ink-border-soft px-3 py-2 space-y-3">
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-aux text-ink-fg">
              <KeyRound className="size-3.5 text-ink-fg-2" />
              {t('settings.skillPacks.secret.sectionTitle')}
            </div>
            <div className="text-aux text-ink-fg-3">
              {t('settings.skillPacks.secret.sectionDesc')}
            </div>
            {secretsQ.isError && storedSecrets !== undefined && (
              <StaleDataNotice
                updatedAt={secretsQ.dataUpdatedAt}
                onRetry={() => void secretsQ.refetch()}
              />
            )}
            {secretsQ.isError && storedSecrets === undefined ? (
              <QueryErrorState
                title={t('chat.skillUninstallCard.secretsLoadError')}
                error={secretsQ.error}
                retrying={secretsQ.isFetching}
                onRetry={() => void secretsQ.refetch()}
                className="py-3"
              />
            ) : secretsQ.isPending || secrets === undefined ? (
              <div className="flex items-center gap-2 text-aux text-ink-fg-2">
                <Loader2 className="size-3 animate-spin" />
                {t('settings.skillPacks.secret.loading')}
              </div>
            ) : secrets.length === 0 ? (
              <div className="text-aux text-ink-fg-3 italic">
                {t('settings.skillPacks.secret.empty')}
              </div>
            ) : (
              <div className="space-y-2">
                {secrets.map((s) => (
                  <SkillSecretRow
                    key={s.name}
                    skillName={skill.name}
                    secret={s}
                    onChanged={refetchSecrets}
                  />
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t('settings.skillPacks.secret.namePlaceholder')}
                aria-label={t('settings.skillPacks.secret.nameAria')}
                spellCheck={false}
                className="h-7 w-44 font-mono text-aux"
              />
              <Input
                type="password"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                placeholder={t('settings.skillPacks.secret.valuePlaceholder')}
                aria-label={t('settings.skillPacks.secret.valueAria')}
                autoComplete="new-password"
                spellCheck={false}
                className="h-7 flex-1 text-aux"
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void handleAddSecret()}
                disabled={addingSecret || newName.trim() === '' || newValue === ''}
              >
                {addingSecret ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
                {t('settings.skillPacks.secret.add')}
              </Button>
              <SavedIndicator status={addStatus} />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-aux text-ink-fg">{t('settings.skillPacks.config.title')}</div>
            {configQ.isError && configQ.data === undefined ? (
              <QueryErrorState
                title={t('settings.skillPacks.config.loadError')}
                error={configQ.error}
                retryLabel={t('common.reload')}
                retrying={configQ.isFetching}
                onRetry={() => void configQ.refetch()}
                className="py-3"
              />
            ) : configQ.data === undefined ? (
              <div className="flex items-center gap-2 text-aux text-ink-fg-2">
                <Loader2 className="size-3 animate-spin" />
                {t('settings.skillPacks.config.loading')}
              </div>
            ) : (
              <>
                {configQ.isError && (
                  <StaleDataNotice
                    updatedAt={configQ.dataUpdatedAt}
                    onRetry={() => void configQ.refetch()}
                  />
                )}
                {Object.keys(configQ.data).length === 0 && (
                  <p className="text-aux text-ink-fg-3">{t('settings.skillPacks.config.empty')}</p>
                )}
                <SkillConfigEditor
                  name={skill.name}
                  initial={JSON.stringify(configQ.data, null, 2)}
                  onSaved={() => void qc.invalidateQueries({ queryKey: qk.skillConfig(skill.name) })}
                />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** Skill 安装（supply chain）管理区。self-gates on skillInstallEnabled（default OFF → null，
 *  字节级不渲染；builtin SkillsSection 在 flag off 时行为零变化）。 */
export function SkillPacksSection(): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()

  const { data: enabled } = useQuery<boolean>({
    queryKey: qk.chat.config('skillInstallEnabled'),
    queryFn: fetchSkillInstallEnabled,
    staleTime: 30_000,
    retry: false
  })

  // 与 SkillsSection 共享 ['skills'] 缓存（同一 resolved 列表），此处只筛 pack 安装行。
  const skillsQ = useQuery<SkillSummary[]>({
    queryKey: qk.skills(),
    queryFn: () => api.chat.listSkills(),
    enabled: enabled === true
  })
  const skills = skillsQ.data

  const packs = (skills ?? []).filter((s) => PACK_SOURCE_TYPES.has(s.sourceType))

  const { data: updatesData } = useQuery<SkillUpdatesResult>({
    queryKey: qk.skillUpdates(),
    queryFn: () => api.chat.checkSkillUpdates!(false),
    enabled: enabled === true && packs.length > 0 && api.chat.checkSkillUpdates != null,
    staleTime: 600_000,
    retry: false,
    meta: { optional: '只用来提示「有可用更新」；读不到就不提示，手动「检查更新」会单独报错' }
  })

  const [installOpen, setInstallOpen] = React.useState(false)
  const [dialogSeed, setDialogSeed] = React.useState(0)
  const [updatePreview, setUpdatePreview] = React.useState<SkillPackPreview | null>(null)
  const [checkingUpdates, setCheckingUpdates] = React.useState(false)
  const [preparingName, setPreparingName] = React.useState<string | null>(null)

  const openInstall = (): void => {
    setUpdatePreview(null)
    setDialogSeed((n) => n + 1)
    setInstallOpen(true)
  }
  useRegisterPaletteCommands(
    'skill-packs',
    [
      {
        id: 'install',
        label: t('palette.commands.installSkill'),
        keywords: ['install skill', '安装技能'],
        icon: Download,
        run: openInstall
      }
    ],
    { title: t('palette.context.skillPacks'), level: 'page', enabled: enabled === true }
  )

  // flag-off (false / undefined) → byte-level no-render (DOM has no section).
  if (!enabled) return null

  const updateMap = new Map<string, SkillUpdateItem>(
    (updatesData?.skills ?? []).map((u) => [u.name, u])
  )
  const updatesCount = updatesData?.updatesAvailableCount ?? 0

  const onChanged = (): void => {
    void qc.invalidateQueries({ queryKey: qk.skills() })
    void qc.invalidateQueries({ queryKey: qk.skillUpdates() })
  }

  async function handleCheckUpdates(): Promise<void> {
    if (!api.chat.checkSkillUpdates) return
    setCheckingUpdates(true)
    try {
      const res = await api.chat.checkSkillUpdates(true)
      qc.setQueryData<SkillUpdatesResult>(qk.skillUpdates(), res)
      if (res.updatesAvailableCount > 0) {
        toastSuccess(
          t('settings.skillPacks.updates.foundToast', { count: res.updatesAvailableCount })
        )
      } else {
        toastSuccess(t('settings.skillPacks.updates.upToDateToast'))
      }
    } catch (err) {
      toastFailure({ title: t('settings.skillPacks.updates.checkFailed'), error: err, t })
    } finally {
      setCheckingUpdates(false)
    }
  }

  async function handlePrepareUpdate(name: string): Promise<void> {
    if (!api.chat.prepareSkillUpdate) return
    setPreparingName(name)
    try {
      const preview = await api.chat.prepareSkillUpdate(name)
      setUpdatePreview(preview)
      setDialogSeed((n) => n + 1)
      setInstallOpen(true)
    } catch (err) {
      toastFailure({
        title: t('settings.skillPacks.dialog.fetchFailed'),
        error: err,
        t,
        detail: packErrorDetail(err, t)
      })
    } finally {
      setPreparingName(null)
    }
  }

  return (
    <Section title={t('settings.skillPacks.title')} helper={t('settings.skillPacks.helper')}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {!skillsQ.isError && (
            <span className="text-aux text-ink-fg-2">
              {skillsQ.isPending
                ? t('settings.skills.loading')
                : packs.length === 0
                  ? t('settings.skillPacks.installedNone')
                  : t('settings.skillPacks.installedCount', { count: packs.length })}
            </span>
          )}
          {updatesCount > 0 && (
            <span className="inline-flex items-center rounded-full border border-warn/40 bg-warn/10 px-2 py-0.5 text-aux text-warn">
              {t('settings.skillPacks.updates.availableCount', { count: updatesCount })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {packs.length > 0 && api.chat.checkSkillUpdates && (
            <Button
              size="sm"
              variant="ghost"
              disabled={checkingUpdates}
              onClick={() => void handleCheckUpdates()}
            >
              {checkingUpdates ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 size-3.5" />
              )}
              {checkingUpdates
                ? t('settings.skillPacks.updates.checking')
                : t('settings.skillPacks.updates.checkButton')}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={openInstall}
          >
            <Download className="mr-1.5 size-3.5" />
            {t('settings.skillPacks.installButton')}
          </Button>
        </div>
      </div>
      {skillsQ.isError && (
        <QueryErrorState
          title={t('settings.skills.loadError')}
          error={skillsQ.error}
          retryLabel={t('common.reload')}
          retrying={skillsQ.isFetching}
          onRetry={() => void skillsQ.refetch()}
        />
      )}
      {packs.map((skill) => (
        <PackRow
          key={skill.name}
          skill={skill}
          updateInfo={updateMap.get(skill.name) ?? null}
          preparingUpdate={preparingName === skill.name}
          onPrepareUpdate={(name) => void handlePrepareUpdate(name)}
          onChanged={onChanged}
        />
      ))}
      <SkillInstallDialog
        key={dialogSeed}
        open={installOpen}
        initialPreview={updatePreview}
        onOpenChange={(next) => {
          setInstallOpen(next)
          if (!next) setUpdatePreview(null)
        }}
        onInstalled={onChanged}
      />
    </Section>
  )
}
