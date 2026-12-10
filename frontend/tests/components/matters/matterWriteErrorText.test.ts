import { describe, expect, test } from 'vitest'

import { matterWriteErrorText } from '@shared/components/matters/matterWriteErrorText'
import { describeError } from '@shared/lib/describeError'
import i18n from '@shared/i18n'

const coded = (code: string): Error => Object.assign(new Error('matter version changed'), { code })

describe('matterWriteErrorText', () => {
  test.each(['zh-CN', 'en-US'])(
    '%s：领域错误码有专门说法，其余用通用说法，都不露原文',
    async (lng) => {
      await i18n.changeLanguage(lng)
      const conflict = matterWriteErrorText(coded('E_VERSION_CONFLICT'), i18n.t)
      expect(conflict).toBe(i18n.t('matters.toast.conflict'))
      expect(matterWriteErrorText(coded('E_UPDATE_STALE'), i18n.t)).toBe(conflict)
      for (const code of [
        'E_VERSION_CONFLICT',
        'E_CHILD_NOT_FOUND',
        'E_MATTER_NOT_FOUND',
        'E_INVALID_STATE',
        'E_DISPATCH_ACTIVE',
        'E_SOMETHING_NEW'
      ]) {
        const text = matterWriteErrorText(coded(code), i18n.t)
        expect(text).not.toMatch(/E_[A-Z]|matter version changed|matters\./)
      }
      const network = new TypeError('fetch failed')
      expect(matterWriteErrorText(network, i18n.t)).toBe(describeError(network, i18n.t).message)
    }
  )
})
