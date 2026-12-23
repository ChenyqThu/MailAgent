// 新建日程放进哪个日历。空串 = 默认日历，由后端决定是哪一个。

import { useTranslation } from 'react-i18next'

import { FormSelect } from './FormSelect'

/** Radix 的选项不收空值。 */
const DEFAULT_CALENDAR = '__default__'

interface Props {
  id?: string
  calendars: readonly string[]
  value: string
  onChange: (name: string) => void
  disabled?: boolean
  className?: string
}

export function CalendarSelect({
  calendars,
  value,
  onChange,
  ...trigger
}: Props): React.ReactElement {
  const { t } = useTranslation()
  return (
    <FormSelect
      {...trigger}
      aria-label={t('calendar.form.labelCalendar', '日历')}
      value={value || DEFAULT_CALENDAR}
      onChange={(name) => onChange(name === DEFAULT_CALENDAR ? '' : name)}
      options={[
        { value: DEFAULT_CALENDAR, label: t('calendar.form.calendarDefault', '默认日历') },
        ...calendars.map((name) => ({ value: name, label: name }))
      ]}
    />
  )
}
