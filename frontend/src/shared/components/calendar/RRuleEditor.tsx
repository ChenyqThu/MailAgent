// 重复规则编辑器 —— 一句话式（08-27 P4d 重排形态）。
//
// 原来是四个并排下拉各占一行（重复 / 每 N 单位 / 星期 / 结束方式），得把四个控件的
// 值在脑子里拼起来才知道自己设了什么。现在按读的顺序排成一句：
//
//   每 [1] [周▾] 的 [一][三] · [次数后结束▾] [10] 次
//   每周一、三，共 10 次                      ← 自然语言回显，说的就是上面这行
//
// 🔴 逻辑层 `lib/rrule.ts`（build/parse）一行没动，本批只动形态；回显那一句在
// `lib/rruleSummary.ts`（纯函数 + 词条模板，可脱离 React 单测）。

import { useTranslation } from 'react-i18next'

import { WEEKDAYS, type RRuleState, type RRuleFreq, type RRuleEnd } from './lib/rrule'
import { rruleSummaryLabels, summarizeRRule } from './lib/rruleSummary'
import { FormSelect } from './FormSelect'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { Label } from '@shared/components/ui/label'
import { cn } from '@shared/lib/cn'

interface Props {
  value: RRuleState
  onChange: (next: RRuleState) => void
  /** edit 周期事件时显示 "影响整个系列" 提示 (切片 1b: 改 = 改整系列). */
  seriesHint?: boolean
  /** 日程开始那天是周几（'MO'…'SU'）。知道时，改成每周重复先选上它。 */
  startWeekday?: string
}

export function RRuleEditor({
  value,
  onChange,
  seriesHint = false,
  startWeekday
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const set = (patch: Partial<RRuleState>): void => onChange({ ...value, ...patch })

  // 控件上的单位词 / 星期词与回显那一句共用同一个 bag（见 rruleSummaryLabels）。
  // 单位词兼任 FREQ 下拉的选项 —— 句子里读作「每 1 周」，不必再有一个「每周」。
  const labels = rruleSummaryLabels((key, dflt) => t(key, dflt))
  const UNIT = labels.units
  const DAY_LABELS = labels.days

  const toggleDay = (d: string): void => {
    set({
      byday: value.byday.includes(d) ? value.byday.filter((x) => x !== d) : [...value.byday, d]
    })
  }

  const repeats = value.freq !== 'NONE'

  return (
    <div>
      <Label className="mb-1.5 block" htmlFor="ef-rrule-freq">
        {t('calendar.form.repeat.label', '重复')}
      </Label>

      {/* 一行读下来就是一句话；窄宽下换行，语序不变。 */}
      <div className="flex flex-wrap items-center gap-1.5 text-aux text-ink-fg-1">
        {repeats && (
          <>
            <span>{t('calendar.form.repeat.everyPrefix', '每')}</span>
            <Input
              type="number"
              min={1}
              max={99}
              className="w-14 px-2 text-center tabular-nums"
              value={value.interval}
              onChange={(e) =>
                set({ interval: Math.max(1, parseInt(e.target.value || '1', 10) || 1) })
              }
              aria-label={t('calendar.form.repeat.intervalAria', '重复间隔')}
            />
          </>
        )}
        <FormSelect<RRuleFreq>
          id="ef-rrule-freq"
          aria-label={t('calendar.form.repeat.label', '重复')}
          className="w-auto"
          value={value.freq}
          onChange={(freq) =>
            set(
              freq === 'WEEKLY' && startWeekday && value.byday.length === 0
                ? { freq, byday: [startWeekday] }
                : { freq }
            )
          }
          options={[
            { value: 'NONE', label: t('calendar.form.repeat.freqNone', '不重复') },
            { value: 'DAILY', label: UNIT.DAILY },
            { value: 'WEEKLY', label: UNIT.WEEKLY },
            { value: 'MONTHLY', label: UNIT.MONTHLY },
            { value: 'YEARLY', label: UNIT.YEARLY }
          ]}
        />

        {value.freq === 'WEEKLY' && (
          <>
            <span>{t('calendar.form.repeat.onDaysPrefix', '的')}</span>
            <span
              className="flex items-center gap-0.5"
              role="group"
              aria-label={t('calendar.form.repeat.bydayAria', '每周重复日')}
            >
              {WEEKDAYS.map((d) => (
                <Button
                  key={d}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    'min-w-7 px-1.5 font-normal',
                    value.byday.includes(d) &&
                      'bg-ink-fg/10 font-medium text-ink-fg hover:bg-ink-fg/10'
                  )}
                  aria-pressed={value.byday.includes(d)}
                  onClick={() => toggleDay(d)}
                >
                  {DAY_LABELS[d]}
                </Button>
              ))}
            </span>
          </>
        )}

        {repeats && (
          <>
            <FormSelect<RRuleEnd>
              className="w-auto"
              value={value.end}
              onChange={(end) => set({ end })}
              aria-label={t('calendar.form.repeat.endAria', '结束方式')}
              options={[
                { value: 'never', label: t('calendar.form.repeat.endNever', '永不结束') },
                { value: 'count', label: t('calendar.form.repeat.endCount', '次数后结束') },
                { value: 'until', label: t('calendar.form.repeat.endUntil', '直到日期') }
              ]}
            />
            {value.end === 'count' && (
              <>
                <Input
                  type="number"
                  min={1}
                  max={999}
                  className="w-14 px-2 text-center tabular-nums"
                  value={value.count}
                  onChange={(e) =>
                    set({ count: Math.max(1, parseInt(e.target.value || '1', 10) || 1) })
                  }
                  aria-label={t('calendar.form.repeat.countAria', '重复次数')}
                />
                <span>{t('calendar.form.repeat.countSuffix', '次')}</span>
              </>
            )}
            {value.end === 'until' && (
              <Input
                type="date"
                className="w-auto tabular-nums"
                value={value.until}
                onChange={(e) => set({ until: e.target.value })}
                aria-label={t('calendar.form.repeat.untilAria', '结束日期')}
              />
            )}
          </>
        )}
      </div>

      {repeats && (
        <div className="mt-1.5 text-aux text-ink-fg-2" data-testid="rrule-summary">
          {summarizeRRule(value, labels)}
        </div>
      )}

      {repeats && seriesHint && (
        <div className="mt-1 text-aux text-ink-fg-2">
          {t('calendar.form.repeat.seriesHint', '修改重复规则将应用到整个系列')}
        </div>
      )}
    </div>
  )
}
