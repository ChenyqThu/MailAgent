// Connectors 配置台 —— 内置工具功能域的右栏 detail（Lane B）。
//
// 数据面与旧 settings/custom-ai/ToolApprovalSection 完全同源：行来自 GET /api/agent/tool-prefs
// （canonical 注册表在 Python tool_prefs.py，**前端不手抄工具名** —— 分组、默认档、
// configurable、dangerAuto 全是 wire 字段）；写入先改界面，结束后由页面重拉。
// 迁移时**必须保住**的语义（复核抓过的真 bug 逐条在此落位）：
//   · dangerAuto 行设 auto → 一次性红色确认；**组级批量设 auto 且组里有 dangerAuto 可配行
//     同样先过红确认**（否则「calendar 组批量 auto」恰好只改 delete 一行、静默绕过单行确认）。
//   · configurable=false 行渲染成禁用而不是消失，「为什么锁着」由 fixedAsk 药丸 + tip 解释
//     （send=收件人白名单 / run_command=policy_rules / 供应链与 custom-agent CRUD 恒弹卡）。
//   · deny 与 auto/ask 不同轴（作用在注册面：模型根本看不见），effective 文案单独说。
//   · send 收件人白名单 = email_prepare_send 唯一的免卡形状，跟着 outbound 组走。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { Ban, Check, HandIcon, LockIcon, TriangleAlert } from '@shared/components/icons'
import { useMailApi } from '@shared/hooks/useMailApi'
import { formatList } from '@shared/lib/formatList'
import { toastFailure } from '@shared/lib/toastFailure'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { toolTitle } from '@shared/components/chat/tool_steps'
import { toastSuccess } from '@shared/state/toast'
import type {
  ToolApprovalPrefRow,
  ToolApprovalPrefsPayload,
  ToolApprovalTierValue
} from '@shared/api/types'

import { withTier } from './consoleShared'
import { BulkMenu, SegIconSelect, ToolCategoryGroup, type SegOption } from './parts'
import type { useTierWrites } from './useTierWrites'

const TIER_ICONS: Record<
  ToolApprovalTierValue,
  React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
> = {
  auto: Check,
  ask: HandIcon,
  deny: Ban
}

function ToolPrefRow({
  row,
  onChange,
  onClear
}: {
  row: ToolApprovalPrefRow
  onChange(row: ToolApprovalPrefRow, next: ToolApprovalTierValue): void
  onClear(row: ToolApprovalPrefRow): void
}): React.ReactElement {
  const { t } = useTranslation()
  const tool = toolTitle(row.toolName, t)
  const options: SegOption<ToolApprovalTierValue>[] = (['auto', 'ask', 'deny'] as const).map(
    (tier) => ({
      value: tier,
      label: t(`settings.ai.toolPrefs.tier.${tier}`),
      icon: TIER_ICONS[tier]
    })
  )
  return (
    <div className="flex items-start gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <HoverTip text={tool.title}>
            <span className="break-all text-body text-ink-fg">{tool.text}</span>
          </HoverTip>
          {row.dangerAuto ? (
            <StatusText tone="warn">{t('settings.ai.toolPrefs.danger')}</StatusText>
          ) : null}
          {!row.configurable ? (
            <StatusText icon={<LockIcon size={14} active={false} />}>
              {t('settings.ai.toolPrefs.fixedAsk')}
            </StatusText>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 text-aux text-ink-fg-2">
          <span>{t(`settings.ai.toolPrefs.effective.${row.effectiveTier}`)}</span>
          {row.tier == null ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t('settings.ai.toolPrefs.followDefault')}</span>
            </>
          ) : row.configurable ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 font-normal text-ink-fg-2 underline"
              onClick={() => onClear(row)}
            >
              {t('settings.ai.toolPrefs.clearOverride')}
            </Button>
          ) : null}
        </div>
        {/* 不可配置行不能只是灰掉：把「为什么锁着」摊开写在行下（PRD §5 硬要求）。 */}
        {!row.configurable ? (
          <div className="text-aux text-ink-fg-2">{t('settings.ai.toolPrefs.fixedAskTip')}</div>
        ) : null}
      </div>
      <SegIconSelect
        value={row.effectiveTier}
        options={options}
        disabled={!row.configurable}
        ariaLabel={`${t('settings.ai.toolPrefs.tier.label')} · ${tool.text}`}
        onChange={(next) => onChange(row, next)}
      />
    </div>
  )
}

/** send 收件人白名单编辑（D2=a：send 唯一免卡形状；空 = 恒 ask）。旧 ToolApprovalSection
 *  原样搬来 —— 保存走 setSendWhitelist，服务端回规范化列表。 */
function SendWhitelistEditor({
  entries,
  onSaved
}: {
  entries: string[]
  onSaved(next: string[]): void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const [draft, setDraft] = React.useState(entries.join(', '))
  const [saving, setSaving] = React.useState(false)
  const [dirty, setDirty] = React.useState(false)

  async function save(): Promise<void> {
    setSaving(true)
    try {
      const recipients = draft
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      const normalized = await api.chat.setSendWhitelist(recipients)
      onSaved(normalized)
      // 服务端回**规范化**列表 —— 草稿直接对齐它（旧实现靠「entries 变了且不 dirty 就同步」
      // 的 effect；本页里 entries 的唯一外部来源就是这次保存，直接写省掉 set-state-in-effect）。
      setDraft(normalized.join(', '))
      setDirty(false)
      toastSuccess(t('settings.ai.toolPrefs.sendWhitelist.saved', { count: normalized.length }))
    } catch (err) {
      toastFailure({ title: t('settings.ai.toolPrefs.sendWhitelist.saveFailed'), error: err, t })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Surface className="mt-4">
      <div className="text-body font-semibold text-ink-fg">
        {t('settings.ai.toolPrefs.sendWhitelist.label')}
      </div>
      <div className="text-aux text-ink-fg-2">
        {t('settings.ai.toolPrefs.sendWhitelist.helper')}
      </div>
      <div className="mt-2 flex items-start gap-2">
        <textarea
          value={draft}
          rows={2}
          spellCheck={false}
          placeholder={t('settings.ai.toolPrefs.sendWhitelist.placeholder')}
          onChange={(e) => {
            setDraft(e.target.value)
            setDirty(true)
          }}
          className="min-h-[3.25rem] flex-1 resize-y rounded-[var(--r-ctl)] border border-ink-border input-surface px-3 py-1.5 font-mono text-aux text-ink-fg placeholder:text-ink-fg-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        />
        <Button
          size="sm"
          variant="secondary"
          pending={saving}
          disabled={!dirty}
          onClick={() => void save()}
        >
          {t('settings.ai.toolPrefs.sendWhitelist.save')}
        </Button>
      </div>
    </Surface>
  )
}

export function BuiltinDetailPane({
  group,
  data,
  tiers,
  onWhitelistSaved
}: {
  group: string
  data: ToolApprovalPrefsPayload
  /** 页面级写通道，左栏的「重置所有内置工具」与这里共用。 */
  tiers: ReturnType<typeof useTierWrites<ToolApprovalTierValue, ToolApprovalPrefsPayload>>
  onWhitelistSaved(next: string[]): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = useMailApi()
  // 🔴 owner 拍板（0812 撤回 08-06 的"默认折叠"）：类别**默认展开**，用户可手动收起。
  // 「换功能域折叠态归零」仍由父级 key={group} 重挂载承担（不是 effect 里 setState ——
  // react-hooks/set-state-in-effect），所以切组会回到展开态，这正是要的行为。
  const [expanded, setExpanded] = React.useState(true)
  const [confirmDanger, setConfirmDanger] = React.useState<
    | { kind: 'row'; row: ToolApprovalPrefRow }
    | { kind: 'bulk'; group: string; dangerTools: string[] }
    | null
  >(null)

  const rows = React.useMemo(() => data.tools.filter((r) => r.group === group), [data, group])

  function handleTier(row: ToolApprovalPrefRow, next: ToolApprovalTierValue): void {
    if (next === 'auto' && row.dangerAuto) {
      setConfirmDanger({ kind: 'row', row })
      return
    }
    setTier(row, next)
  }

  function setTier(row: ToolApprovalPrefRow, next: ToolApprovalTierValue | null): void {
    tiers.setTier({ name: row.toolName, label: toolTitle(row.toolName, t).text, next })
  }

  function runBulk(tier: ToolApprovalTierValue | null): void {
    tiers.replaceAll({
      run: async () => (await api.chat.bulkSetToolPrefs({ tier, group })).updated ?? 0,
      preview: (cache) => withTier(cache, (row) => row.group === group, tier),
      doneTitle: (count) => t('settings.ai.toolPrefs.bulkDone', { count }),
      errorTitle: t('settings.ai.toolPrefs.bulkFailed')
    })
  }

  function handleBulk(tier: ToolApprovalTierValue | null): void {
    if (tier === 'auto') {
      const dangerTools = rows.filter((r) => r.dangerAuto && r.configurable).map((r) => r.toolName)
      if (dangerTools.length > 0) {
        setConfirmDanger({ kind: 'bulk', group, dangerTools })
        return
      }
    }
    runBulk(tier)
  }

  const bulkItems = [
    { key: 'auto', label: t('settings.ai.toolPrefs.bulk.auto'), icon: TIER_ICONS.auto },
    { key: 'ask', label: t('settings.ai.toolPrefs.bulk.ask'), icon: TIER_ICONS.ask },
    { key: 'deny', label: t('settings.ai.toolPrefs.bulk.deny'), icon: TIER_ICONS.deny },
    { key: 'clear', label: t('settings.ai.toolPrefs.bulk.clear') }
  ]

  const hasSendWhitelist = rows.some((r) => r.toolName === 'email_prepare_send')
  const readOnlyToolsNote =
    group === 'supply'
      ? t('connectorsConsole.builtinReadOnlyTools.supply')
      : group === 'agents'
        ? t('connectorsConsole.builtinReadOnlyTools.agents')
        : null

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lead font-semibold text-ink-fg">
            {t(`settings.ai.toolPrefs.group.${group}`)}
          </h2>
          <p className="mt-1 text-aux text-ink-fg-2">
            {t(`connectorsConsole.builtinGroupDesc.${group}`, {
              defaultValue: t('settings.ai.toolPrefs.helper')
            })}
          </p>
          {readOnlyToolsNote != null ? (
            <p className="mt-1 text-aux text-ink-fg-2">{readOnlyToolsNote}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <HoverTip text={t('settings.ai.toolPrefs.presetTip')}>
            <Button
              size="sm"
              variant="ghost"
              disabled={tiers.replacing}
              onClick={() =>
                tiers.replaceAll({
                  run: async () => (await api.chat.applyToolPrefsPreset()).updated ?? 0,
                  preview: (cache) =>
                    withTier(
                      cache,
                      (row) => cache.acceptEditsPreset.includes(row.toolName),
                      'auto'
                    ),
                  doneTitle: (count) => t('settings.ai.toolPrefs.presetDone', { count }),
                  errorTitle: t('settings.ai.toolPrefs.presetFailed')
                })
              }
            >
              {t('settings.ai.toolPrefs.preset')}
            </Button>
          </HoverTip>
        </div>
      </div>

      {confirmDanger != null ? (
        <Surface className="mt-3">
          <div className="flex items-center gap-1.5 text-aux font-semibold text-fail">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            {t('settings.ai.toolPrefs.dangerConfirmTitle', {
              tool:
                confirmDanger.kind === 'row'
                  ? toolTitle(confirmDanger.row.toolName, t).text
                  : formatList(
                      confirmDanger.dangerTools.map((name) => toolTitle(name, t).text),
                      i18n.language
                    )
            })}
          </div>
          <p className="mt-1 text-aux text-ink-fg-2">
            {t('settings.ai.toolPrefs.dangerConfirmBody')}
          </p>
          <div className="mt-2 flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setConfirmDanger(null)}>
              {t('settings.ai.toolPrefs.cancel')}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                const pending = confirmDanger
                setConfirmDanger(null)
                if (pending == null) return
                if (pending.kind === 'row') {
                  setTier(pending.row, 'auto')
                } else {
                  runBulk('auto')
                }
              }}
            >
              {t(
                confirmDanger.kind === 'row'
                  ? 'settings.ai.toolPrefs.confirmAuto'
                  : 'settings.ai.toolPrefs.confirmAutoBulk'
              )}
            </Button>
          </div>
        </Surface>
      ) : null}

      <div className="mt-3">
        <ToolCategoryGroup
          id={`console-builtin-${group}`}
          expanded={expanded}
          onToggle={() => setExpanded((v) => !v)}
          label={t(`settings.ai.toolPrefs.group.${group}`)}
          count={rows.length}
          bulk={
            <BulkMenu
              ariaLabel={`${t('settings.ai.toolPrefs.bulk.label')} · ${t(`settings.ai.toolPrefs.group.${group}`)}`}
              items={bulkItems}
              onApply={(key) => handleBulk(key === 'clear' ? null : (key as ToolApprovalTierValue))}
            />
          }
        >
          <div className="divide-y divide-[var(--hairline)]">
            {rows.map((row) => (
              <ToolPrefRow
                key={row.toolName}
                row={row}
                onChange={handleTier}
                onClear={(r) => setTier(r, null)}
              />
            ))}
          </div>
        </ToolCategoryGroup>
      </div>

      {hasSendWhitelist ? (
        <SendWhitelistEditor entries={data.sendWhitelist} onSaved={onWhitelistSaved} />
      ) : null}
    </div>
  )
}
