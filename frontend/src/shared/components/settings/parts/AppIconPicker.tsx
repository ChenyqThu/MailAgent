import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { RadioGroup, RadioGroupTile } from '@shared/components/ui/radio-group'
import { APP_ICON_IDS, type AppIconId } from '@shared/lib/appIcons'
import { detectUiPlatform } from '@shared/lib/mailBackend'
import { useAppearance } from '@shared/state/appearance'

const THUMBNAILS = import.meta.glob<string>('../../../assets/app-icons/*.webp', {
  eager: true,
  import: 'default'
})

export function AppIconPicker(): React.ReactElement {
  const { t } = useTranslation()
  const appIcon = useAppearance((s) => s.appIcon)
  const setAppIcon = useAppearance((s) => s.setAppIcon)

  return (
    <div className="tile rounded-[var(--r-card)] p-5 border border-ink-border-soft">
      <RadioGroup
        value={appIcon}
        onValueChange={(id) => setAppIcon(id as AppIconId)}
        aria-label={t('settings.general.appIcon.title')}
        className="mb-3 grid-cols-[repeat(auto-fill,minmax(100px,1fr))]"
      >
        {APP_ICON_IDS.map((id) => (
          <RadioGroupTile key={id} value={id}>
            <img
              src={THUMBNAILS[`../../../assets/app-icons/${id}.webp`]}
              alt=""
              draggable={false}
              className="size-16"
            />
            {t(`settings.general.appIcon.names.${id}`)}
          </RadioGroupTile>
        ))}
      </RadioGroup>
      <p className="text-aux text-ink-fg-2 leading-relaxed">
        {t(`settings.general.appIcon.${detectUiPlatform() === 'darwin' ? 'noteMac' : 'noteOther'}`)}
      </p>
    </div>
  )
}
