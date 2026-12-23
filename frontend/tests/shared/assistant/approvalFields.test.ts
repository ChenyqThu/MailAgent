import { describe, expect, it } from 'vitest'

import i18n from '@shared/i18n'
import { approvalFieldLabel, approvalValueText } from '@shared/assistant/approvalFields'

const t = i18n.getFixedT('zh-CN')

describe('审批卡里参数的说法', () => {
  it('事项类操作的参数都有中文名，和事项页同一套叫法', () => {
    const raw = ['summary', 'item_id', 'waiting_context', 'goal_checks', 'target_public_id', 'refs']
    for (const name of raw) {
      expect(approvalFieldLabel(name, t)).toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('写资料库文件的参数和方式都是中文', () => {
    for (const name of ['mode', 'path', 'file_id', 'expected_hash', 'content', 'change_note']) {
      expect(approvalFieldLabel(name, t)).toMatch(/[\u4e00-\u9fff]/)
    }
    expect(approvalValueText('mode', 'create_new', t, 'zh-CN')).toBe('新建文件')
    expect(approvalValueText('mode', 'overwrite', t, 'zh-CN')).toBe('覆盖原文件')
  })

  it('不认识的参数用原名，不隐藏', () => {
    expect(approvalFieldLabel('some_new_param', t)).toBe('some new param')
  })

  it('操作写成人话；不认识的原样给出', () => {
    expect(approvalValueText('operation', 'unlink', t, 'zh-CN')).toBe('解除关联')
    expect(approvalValueText('operation', 'merge_all', t, 'zh-CN')).toBe('merge_all')
  })
})
