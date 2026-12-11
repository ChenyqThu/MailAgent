// 设置里的数据库位置用不了时（指向文件夹，或文件不在了），主进程改用默认位置。
// 这里负责把这件事告诉用户；不移动、不复制、不新建任何数据库文件。

import { dialog } from 'electron'

import type { DbLocation } from '@shared/api/types'

import { describeDbLocation } from './db'
import { updateSettingsPatch } from './handlers/settings'

function overrideProblem(location: DbLocation): { text: string; folder: boolean } | null {
  const { override } = location
  if (location.source === 'env' || override === null || override.problem === null) return null
  return override.problem === 'folder'
    ? {
        text: `设置里记录的本地数据位置是一个文件夹，不是数据库文件：\n${override.path}`,
        folder: true
      }
    : { text: `找不到设置里记录的本地数据文件：\n${override.path}`, folder: false }
}

/**
 * 启动后台之前调用。自定义位置用不了、默认位置也没有数据库时，后台一启动就会新建空库，
 * 看起来像邮件全没了，所以先问。返回 false 表示用户选择退出。
 */
export async function confirmEmptyDbStart(): Promise<boolean> {
  const location = describeDbLocation()
  const problem = overrideProblem(location)
  if (problem === null || location.defaultExists) return true
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: '找不到本地数据',
    detail:
      `${problem.text}\n\n` +
      (problem.folder
        ? '默认位置也没有数据。如果不想从空的数据开始，请先退出。\n\n'
        : '默认位置也没有数据。如果数据在外接硬盘上，请先退出，接好硬盘后再打开 MailAgent。\n\n') +
      '也可以重新开始：MailAgent 会在默认位置新建一份空的本地数据，再从邮箱重新同步。',
    buttons: ['退出', '重新开始'],
    defaultId: 0,
    cancelId: 0
  })
  return response === 1
}

/** 打开窗口之后调用。自定义位置用不了、正在用默认位置里已有的数据库时，说明原因。 */
export async function explainDbFallback(): Promise<void> {
  const problem = overrideProblem(describeDbLocation())
  if (problem === null) return
  const { response } = await dialog.showMessageBox({
    type: 'info',
    message: '正在使用默认位置的本地数据',
    detail:
      `${problem.text}\n\n` +
      (problem.folder ? '' : '如果文件在外接硬盘上，接好硬盘后重新打开 MailAgent 即可。\n\n') +
      '如果以后都用默认位置，可以点「恢复默认位置」，不再提示。',
    buttons: ['知道了', '恢复默认位置'],
    defaultId: 0,
    cancelId: 0
  })
  if (response === 1) updateSettingsPatch({ dbPath: null })
}
