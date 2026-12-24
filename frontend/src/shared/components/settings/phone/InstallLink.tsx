// 「去装 iPhone 版」：打开官网的手机页，那里有给 iPhone 扫的安装码。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import { openExternalUrl } from '@shared/ipc/client'

export function InstallLink(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const base = i18n.language.startsWith('en') ? '/en' : ''
  return (
    <Button
      variant="link"
      className="h-auto p-0 font-normal text-ink-fg underline"
      onClick={() => openExternalUrl(`https://mailagent.chenge.ink${base}/101/phone/`)}
    >
      {t('settings.phone.install')}
    </Button>
  )
}
