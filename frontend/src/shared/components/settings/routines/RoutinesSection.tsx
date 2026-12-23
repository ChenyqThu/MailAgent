// 设置 → 事项 →「例行任务」（阶段 6 契约第 4 节）。
//
// 只读概览：把带触发条件的自定义助手和带跟进规则的事项列在一起，每行只跳回原来的编辑界面。
// 这里不发任何写请求，也不复制配置面。数据全部来自现有查询：事项清单和事项页共用同一份缓存。
// 这一节没有动画。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { ArrowUpRightIcon, RefreshCwIcon } from '@shared/components/icons'
import { useCustomAgentsEnabled, useReportConfig } from '@shared/components/agents/hooks'
import { navigateToAgentSettings } from '@shared/components/agents/navigation'
import {
  matterLiveListOptions,
  useMatterFlags,
  useMattersApi
} from '@shared/components/matters/hooks'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { Button } from '@shared/components/ui/button'
import { StatusText } from '@shared/components/ui/StatusText'
import { navEntry, navigateToNavEntry } from '@shared/navigation/registry'

import { Row } from '../parts/Row'
import { Section } from '../parts/Section'
import {
  agentRoutineRow,
  collapseMatterRows,
  matterRoutineRow,
  sortRoutineRows,
  type RoutineRow
} from './routineRows'

/** 一类数据的读取状态。off：这一类的总开关关着，不列 */
type CategoryState = 'off' | 'pending' | 'error' | 'ready'

export function RoutinesSection(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n.language || 'zh-CN'
  const navigate = useNavigate()

  const customAgentsEnabled = useCustomAgentsEnabled()
  const agents = useReportConfig()
  const agentState: CategoryState = !customAgentsEnabled
    ? 'off'
    : agents.isError
      ? 'error'
      : agents.isLoading
        ? 'pending'
        : 'ready'

  const api = useMattersApi()
  const { mattersEnabled, flagsPending, flagsError, refetchFlags } = useMatterFlags()
  const matters = useInfiniteQuery({ ...matterLiveListOptions(api), enabled: mattersEnabled })
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = matters
  // 一件事项一行，要把剩下的页取完才数得全（写法同 useMatterListRows）。出错就停，留给重试。
  React.useEffect(() => {
    if (mattersEnabled && hasNextPage && !isFetching && !isFetchNextPageError) {
      void fetchNextPage()
    }
  }, [mattersEnabled, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage])
  const matterState: CategoryState = flagsPending
    ? 'pending'
    : flagsError
      ? 'error'
      : !mattersEnabled
        ? 'off'
        : matters.isError
          ? 'error'
          : matters.isPending || hasNextPage
            ? 'pending'
            : 'ready'

  const rows = React.useMemo(() => {
    const collected: RoutineRow[] = []
    if (agentState === 'ready') {
      for (const agent of agents.agents) {
        const row = agentRoutineRow(agent, t, locale)
        if (row) collected.push(row)
      }
    }
    if (matterState === 'ready') {
      for (const page of matters.data?.pages ?? []) {
        for (const matter of page.items) {
          const row = matterRoutineRow(matter, t, locale)
          if (row) collected.push(row)
        }
      }
    }
    return sortRoutineRows(collected, locale)
  }, [agentState, agents.agents, matterState, matters.data, t, locale])

  const [expanded, setExpanded] = React.useState(false)
  const collapsed = collapseMatterRows(rows)
  const visible = expanded ? rows : collapsed.visible
  const hidden = expanded ? 0 : collapsed.hidden

  const pending = agentState === 'pending' || matterState === 'pending'
  const empty = rows.length === 0 && !pending && agentState !== 'error' && matterState !== 'error'

  const openRow = (row: RoutineRow): void => {
    if (row.kind === 'agent') {
      navigateToAgentSettings(navigate, row.id)
      return
    }
    useMatterNavigation.getState().open(row.id)
    navigateToNavEntry(navigate, navEntry('matters'))
  }

  return (
    <Section title={t('settings.routines.title')} helper={t('settings.routines.helper')}>
      {agentState === 'error' ? (
        <FailedRow label={t('settings.routines.agentsFailed')} onRetry={agents.refetch} />
      ) : null}
      {visible.map((row) => (
        <RoutineRowView key={`${row.kind}:${row.id}`} row={row} onOpen={() => openRow(row)} />
      ))}
      {hidden > 0 ? (
        <div className="py-2">
          <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>
            {t('settings.routines.showMore', { count: hidden })}
          </Button>
        </div>
      ) : null}
      {matterState === 'error' ? (
        <FailedRow
          label={t('settings.routines.mattersFailed')}
          onRetry={() => (flagsError ? refetchFlags() : void matters.refetch())}
        />
      ) : null}
      {pending ? <Note text={t('settings.routines.loading')} /> : null}
      {empty ? <Note text={t('settings.routines.empty')} /> : null}
    </Section>
  )
}

function RoutineRowView({
  row,
  onOpen
}: {
  row: RoutineRow
  onOpen: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const nameId = React.useId()
  const buttonId = React.useId()
  const kindLabel =
    row.kind === 'agent' ? t('settings.routines.kindAgent') : t('settings.routines.kindMatter')
  return (
    <Row
      compact
      label={<span id={nameId}>{row.name}</span>}
      helper={row.summary ? `${kindLabel} · ${row.summary}` : kindLabel}
      trailing={
        <StatusText>
          {row.active ? t('settings.routines.active') : t('settings.routines.inactive')}
        </StatusText>
      }
    >
      {/* 名称只作文本节点；按钮的可读名由「打开」和名称两个节点拼成，不把名称插进属性 */}
      <Button
        id={buttonId}
        variant="ghost"
        size="sm"
        aria-labelledby={`${buttonId} ${nameId}`}
        onClick={onOpen}
      >
        <ArrowUpRightIcon size={14} />
        {t('settings.routines.open')}
      </Button>
    </Row>
  )
}

function FailedRow({ label, onRetry }: { label: string; onRetry: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Row compact label={label}>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <RefreshCwIcon size={14} />
        {t('common.reload')}
      </Button>
    </Row>
  )
}

function Note({ text }: { text: string }): React.ReactElement {
  return <div className="py-2.5 text-aux text-ink-fg-2">{text}</div>
}
