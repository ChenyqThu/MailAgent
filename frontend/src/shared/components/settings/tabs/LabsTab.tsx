// Labs 收编纪律：只收默认 OFF 的灰度 flag **或** owner_settings 型实验开关；cutover 恒启用后
// 从此处撤条目。
//
// 两种形态、两条写路径，UI 上刻意长得不一样：
//   • env 型（`MAILAGENT_*`）—— ExperimentalFlagRow：写 .env，多数要重启后端 / 重开 App 才生效，
//     所以带 restartHint：要重启后端的进顶部的重启横幅，要重开 App 的在行内标注。web 构建下
//     不可写（没有本机 .env）。
//   • owner_settings 型 —— OwnerSettingRow：写 agent_config.db 的一行 owner setting，热读生效，
//     **没有重启提示**，桌面与远程 web 共享同一个值（照 chat_approval_mode 的先例）。
//     新实验一律走这条（红线 6：不新增 MAILAGENT_* 变量）。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'

import { Switch } from '@shared/components/ui/switch'
import { setLabs, type LabsFlagValue } from '@shared/api/groupSettings'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { useClipboardCopy } from '@shared/hooks/useClipboardCopy'
import { useLabsFlags } from '@shared/hooks/useLabsFlags'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { applyEnvPatch, useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'

import { AdvancedDisclosure } from '../parts/AdvancedDisclosure'
import { envErrorDetail, settleEnvWrite } from '../parts/envWrite'
import { PageHeader } from '../parts/PageHeader'
import { Row } from '../parts/Row'
import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'
import { Section } from '../parts/Section'
import { settingsTabLabelKey } from '../settingsTabMeta'

type LabFlag =
  | 'MAILAGENT_SKILL_CATALOG_PROMPT'
  | 'MAILAGENT_MEMORY_LAYERS'
  | 'MAILAGENT_AG_UI_MIRROR'

interface ExperimentalFlagRowProps {
  envKey: LabFlag
  checked: boolean
  ready: boolean
  saving: boolean
  label: string
  helper: React.ReactNode
  restartHint: React.ReactNode
  /** 已保存，要重新打开 App 才生效。 */
  waitingForReopen?: boolean
  /** 依赖别的 flag 才有意义时置真（开关变灰，但 helper 仍解释原因）。 */
  dependencyUnmet?: boolean
  status?: React.ReactNode
  onToggle: (checked: boolean) => void
}

function ExperimentalFlagRow({
  envKey,
  checked,
  ready,
  saving,
  label,
  helper,
  restartHint,
  waitingForReopen = false,
  dependencyUnmet = false,
  status,
  onToggle
}: ExperimentalFlagRowProps): React.ReactElement {
  const { t } = useTranslation()
  const badgeClass = useCjkMonoSwap('text-micro font-mono')
  const isWeb = !caps.envWrite
  const { copied, failed, copy } = useClipboardCopy()

  return (
    <Row
      label={label}
      status={status}
      helper={
        <span className="flex flex-col gap-0.5">
          <span>{helper}</span>
          <span className="text-ink-fg-3">{restartHint}</span>
          {/* 配置名只给要手改配置文件的人用，不平铺在页面上。 */}
          <button
            type="button"
            onClick={() => copy(envKey, envKey)}
            aria-label={t('settings.labs.copyConfigNameAria', { name: label })}
            className="self-start text-ink-fg-3 underline-offset-2 hover:text-ink-fg-1 hover:underline"
          >
            {copied === envKey
              ? t('settings.labs.configNameCopied')
              : failed === envKey
                ? t('settings.labs.configNameCopyFailed')
                : t('settings.labs.copyConfigName')}
          </button>
        </span>
      }
      trailing={
        waitingForReopen ? (
          <span
            className={cn(
              badgeClass,
              'inline-flex items-center rounded-full border border-warn/30 bg-warn/10 px-1.5 py-0.5 text-warn'
            )}
          >
            {t('settings.labs.waitingForReopen')}
          </span>
        ) : undefined
      }
    >
      <div className="flex items-center gap-2">
        <Switch
          checked={checked}
          disabled={!ready || isWeb || saving || dependencyUnmet}
          onCheckedChange={onToggle}
          aria-label={label}
        />
      </div>
    </Row>
  )
}

/** owner_settings 型实验行：热读生效 → 无 restartHint、无「重启后端」按钮；写走 serve-api
 *  （不是 .env），所以远程 web 上同样可写，不带 ExperimentalFlagRow 的 isWeb 禁用。 */
function OwnerSettingRow({
  label,
  helper,
  checked,
  busy,
  status,
  onToggle
}: {
  label: string
  helper: React.ReactNode
  checked: boolean
  busy: boolean
  status?: React.ReactNode
  onToggle: (checked: boolean) => void
}): React.ReactElement {
  return (
    <Row label={label} helper={helper} status={status}>
      <Switch checked={checked} disabled={busy} onCheckedChange={onToggle} aria-label={label} />
    </Row>
  )
}

function isEnabled(raw: string): boolean {
  return ['1', 'true'].includes(raw.trim().toLowerCase())
}

export function LabsTab(): React.ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const envState = useEnvStore((s) => s.state)
  const [savingKey, setSavingKey] = React.useState<LabFlag | null>(null)
  const reopenKeys = useRestartStore((s) => s.reopenKeys)
  const labs = useLabsFlags()
  const [saveStatus, setSaveStatus] = useSaveStatus()
  const [statusRow, setStatusRow] = React.useState<LabFlag | 'groupAgents' | null>(null)
  const rowStatus = (row: LabFlag | 'groupAgents'): React.ReactNode =>
    statusRow === row ? <SavedIndicator status={saveStatus} /> : null
  const saveLabs = useMutation({
    mutationFn: (next: LabsFlagValue) => setLabs({ groupAgents: next }),
    onMutate: () => {
      setStatusRow('groupAgents')
      setSaveStatus('saving')
    },
    // 服务端回的是**落库后的**值（pessimistic）：直接写进缓存，群聊视图的下一次渲染就是新模态。
    onSuccess: (flags) => {
      queryClient.setQueryData(qk.labsFlags(), flags)
      setSaveStatus('saved')
    },
    onError: (error) => {
      setSaveStatus('failed')
      toastFailure({
        title: t('settings.toggleFailed', { name: t('settings.labs.groupAgents.label') }),
        error,
        t
      })
    }
  })

  const ready = envState.status === 'ready'
  const values = ready ? envState.snapshot.values : {}
  const skillCatalog = isEnabled(values['MAILAGENT_SKILL_CATALOG_PROMPT'] ?? '')
  const memoryLayers = isEnabled(values['MAILAGENT_MEMORY_LAYERS'] ?? '')
  const agUiMirror = isEnabled(values['MAILAGENT_AG_UI_MIRROR'] ?? '')

  async function saveFlag(
    flag: LabFlag,
    name: string,
    patch: Record<string, string>,
    { reopen = false }: { reopen?: boolean } = {}
  ): Promise<void> {
    setSavingKey(flag)
    setStatusRow(flag)
    setSaveStatus('saving')
    try {
      settleEnvWrite(await applyEnvPatch(patch), { hotReload: reopen })
      // 两态开关：已经在等生效时再切一次，就回到了 App 正在用的值。
      if (reopen) useRestartStore.getState().setReopenPending(flag, !reopenKeys.includes(flag))
      setSaveStatus('saved')
    } catch (error) {
      setSaveStatus('failed')
      toastFailure({
        title: t('settings.toggleFailed', { name }),
        error,
        t,
        detail: envErrorDetail(error, t)
      })
    } finally {
      setSavingKey(null)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow={t('settings.labs.page.eyebrow')}
        title={t(settingsTabLabelKey('labs'))}
        description={t('settings.labs.page.intro')}
      />

      <div
        role="status"
        className="mb-[var(--settings-block-gap,1.75rem)] flex items-start gap-2.5 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2.5"
      >
        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
        <p className="text-aux leading-relaxed text-ink-fg-1">{t('settings.labs.warning')}</p>
      </div>

      <Section title={t('settings.labs.section')}>
        <OwnerSettingRow
          label={t('settings.labs.groupAgents.label')}
          helper={t('settings.labs.groupAgents.helper')}
          checked={labs.groupAgents}
          busy={labs.loading || saveLabs.isPending}
          status={rowStatus('groupAgents')}
          onToggle={(checked) => saveLabs.mutate(checked ? 'on' : 'off')}
        />
        <ExperimentalFlagRow
          envKey="MAILAGENT_SKILL_CATALOG_PROMPT"
          checked={skillCatalog}
          ready={ready}
          saving={savingKey === 'MAILAGENT_SKILL_CATALOG_PROMPT'}
          status={rowStatus('MAILAGENT_SKILL_CATALOG_PROMPT')}
          waitingForReopen={reopenKeys.includes('MAILAGENT_SKILL_CATALOG_PROMPT')}
          label={t('settings.labs.skillCatalogPrompt.label')}
          helper={t('settings.labs.skillCatalogPrompt.helper')}
          restartHint={t('settings.labs.skillCatalogPrompt.restartHint')}
          onToggle={(checked) =>
            void saveFlag(
              'MAILAGENT_SKILL_CATALOG_PROMPT',
              t('settings.labs.skillCatalogPrompt.label'),
              { MAILAGENT_SKILL_CATALOG_PROMPT: checked ? 'true' : 'false' },
              { reopen: true }
            )
          }
        />
        <ExperimentalFlagRow
          envKey="MAILAGENT_MEMORY_LAYERS"
          checked={memoryLayers}
          ready={ready}
          saving={savingKey === 'MAILAGENT_MEMORY_LAYERS'}
          status={rowStatus('MAILAGENT_MEMORY_LAYERS')}
          label={t('settings.labs.memoryLayers.label')}
          helper={t('settings.labs.memoryLayers.helper')}
          restartHint={t('settings.labs.memoryLayers.restartHint')}
          onToggle={(checked) =>
            void saveFlag('MAILAGENT_MEMORY_LAYERS', t('settings.labs.memoryLayers.label'), {
              MAILAGENT_MEMORY_LAYERS: checked ? 'true' : 'false'
            })
          }
        />
        <AdvancedDisclosure
          label={t('settings.labs.advanced.label')}
          helper={t('settings.labs.advanced.helper')}
          className="rounded-none border-0"
        >
          <ExperimentalFlagRow
            envKey="MAILAGENT_AG_UI_MIRROR"
            checked={agUiMirror}
            ready={ready}
            saving={savingKey === 'MAILAGENT_AG_UI_MIRROR'}
            status={rowStatus('MAILAGENT_AG_UI_MIRROR')}
            waitingForReopen={reopenKeys.includes('MAILAGENT_AG_UI_MIRROR')}
            label={t('settings.labs.agUiMirror.label')}
            helper={t('settings.labs.agUiMirror.helper')}
            restartHint={t('settings.labs.agUiMirror.restartHint')}
            onToggle={(checked) =>
              void saveFlag(
                'MAILAGENT_AG_UI_MIRROR',
                t('settings.labs.agUiMirror.label'),
                { MAILAGENT_AG_UI_MIRROR: checked ? 'true' : 'false' },
                { reopen: true }
              )
            }
          />
        </AdvancedDisclosure>
      </Section>
    </>
  )
}
