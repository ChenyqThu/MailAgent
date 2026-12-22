/**
 * 「已替你做的」的行模型 —— **纯模块**：没有先问就做了的事（`/assistant/activity` 的 done）、
 * 今天跑完的智能体、今天生成的报告，合成一列，从新到旧。
 */

import type { TFunction } from 'i18next'

import type { AssistantActivityData } from '@shared/api/assistant'
import type { ReportListItem } from '@shared/api/types'
import { toolTitle } from '@shared/components/chat/tool_steps'
import { matterTitle } from '@shared/lib/matterTitle'

import { epochToMs, type TodayRunItem } from './todayGroups'

type ActivityDone = AssistantActivityData['done'][number]

export type TodayDoneLink =
  | { kind: 'task'; itemId: number }
  | { kind: 'run'; sessionId: number }
  | { kind: 'report'; reportId: string }

/** 撤销要用的编号，连同所属事项（写完要刷新它）。 */
export interface TodayDoneUndo {
  target: NonNullable<ActivityDone['undo']>
  matterPublicId: string
}

export interface TodayDoneRow {
  key: string
  atMs: number
  /** 一句话说清做了什么。 */
  text: string
  undo: TodayDoneUndo | null
  /** null = 没有可以打开的东西，只是一行字。 */
  link: TodayDoneLink | null
}

function doneText(entry: ActivityDone, t: TFunction): string {
  const title = entry.title ?? ''
  switch (entry.kind) {
    case 'task_added':
      return t('today.done.added', {
        title,
        matter: matterTitle(entry.matter_title ?? '', entry.matter_builtin, t)
      })
    case 'task_finished':
      return entry.reason === null
        ? t('today.done.finished', { title })
        : t(`today.done.finishedBy.${entry.reason}`, { title })
    case 'task_delivered':
      return t('today.done.delivered', { title })
    case 'agent_write':
      return t('today.done.agentWrite', {
        action: toolTitle(entry.tool_name ?? '', t).text,
        count: entry.count ?? 1,
        agent: entry.agent_name ?? entry.agent_id ?? ''
      })
  }
}

function activityRow(entry: ActivityDone, t: TFunction): TodayDoneRow {
  const { undo, matter_public_id: matterPublicId, item_id: itemId } = entry
  return {
    key: entry.key,
    atMs: entry.at_ms,
    text: doneText(entry, t),
    undo: undo !== null && matterPublicId !== null ? { target: undo, matterPublicId } : null,
    link: itemId !== null ? { kind: 'task', itemId } : null
  }
}

export function buildDoneRows(
  input: {
    done: readonly ActivityDone[]
    /** 今天跑完的运行。 */
    runs: readonly TodayRunItem[]
    reports: readonly ReportListItem[]
  },
  window: { startMs: number; endMs: number },
  t: TFunction
): TodayDoneRow[] {
  const rows = [
    ...input.done.map((entry) => activityRow(entry, t)),
    ...input.runs.map(
      (item): TodayDoneRow => ({
        key: item.id,
        atMs: item.at,
        text: t('today.done.run', { agent: item.title }),
        undo: null,
        link: item.link.sessionId === null ? null : { kind: 'run', sessionId: item.link.sessionId }
      })
    )
  ]
  for (const report of input.reports) {
    const atMs = epochToMs(report.generated_at ?? report.created_at)
    if (atMs < window.startMs || atMs >= window.endMs) continue
    rows.push({
      key: `report:${report.id}`,
      atMs,
      text: t('today.done.report', {
        title: report.headline || t(`agents.cadence.${report.cadence}`)
      }),
      undo: null,
      link: { kind: 'report', reportId: report.id }
    })
  }
  return sortDone(rows)
}

/** 从新到旧。 */
export function sortDone(rows: readonly TodayDoneRow[]): TodayDoneRow[] {
  return [...rows].sort((a, b) => b.atMs - a.atMs || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}
