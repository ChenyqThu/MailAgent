// 反馈提交失败后诊断包留不留：弹窗会拿同一个路径重试，agent 每次重新组装。

import { existsSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { beforeEach, describe, expect, test, vi } from 'vitest'

const submitToNotion = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  app: { getVersion: () => '4.0.0' },
  dialog: {},
  ipcMain: { handle: vi.fn() },
  shell: {}
}))

vi.mock('@shared/feedback/contract', async () => ({
  ...(await vi.importActual<typeof import('@shared/feedback/contract')>(
    '@shared/feedback/contract'
  )),
  submitFeedbackToNotion: submitToNotion
}))

import { runSubmitFeedback } from '../../src/electron/main/handlers/feedback'

function zipFile(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'feedback-test-')), 'diag.zip')
  writeFileSync(path, 'zip')
  return path
}

beforeEach(() => submitToNotion.mockReset())

describe('runSubmitFeedback — 诊断包的清理', () => {
  test('弹窗提交失败：诊断包留着，重试能带上；成功后清掉', async () => {
    const diagnosticsPath = zipFile()
    const req = { kind: '问题' as const, title: 'x', diagnosticsPath }
    submitToNotion.mockRejectedValueOnce(new Error('offline'))
    await expect(runSubmitFeedback(req)).rejects.toThrow('offline')
    expect(existsSync(diagnosticsPath)).toBe(true)

    submitToNotion.mockResolvedValueOnce('blk-1')
    await expect(runSubmitFeedback(req)).resolves.toEqual({ submissionBlockId: 'blk-1' })
    expect(submitToNotion.mock.calls[1][0].diagnostics).toMatchObject({ name: 'diag.zip' })
    expect(existsSync(diagnosticsPath)).toBe(false)
  })

  test('agent 代发失败：诊断包清掉', async () => {
    const diagnosticsPath = zipFile()
    submitToNotion.mockRejectedValueOnce(new Error('offline'))
    await expect(
      runSubmitFeedback({ kind: '问题', title: 'x', diagnosticsPath, viaAgent: true })
    ).rejects.toThrow('offline')
    expect(existsSync(diagnosticsPath)).toBe(false)
  })
})
