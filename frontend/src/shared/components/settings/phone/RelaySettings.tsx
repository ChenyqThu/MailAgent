// 中继服务器：用默认的，或填自己架设的地址。存在后端数据库里，改了立即生效。

import * as React from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { testRelay, updatePhoneSettings } from '@shared/api/phones'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import { qk } from '@shared/lib/queryKeys'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { toastFailure } from '@shared/lib/toastFailure'

import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { FieldError } from '../parts/FieldError'
import { Row } from '../parts/Row'
import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'
import { SettingSelect } from '../parts/SettingSelect'

/** 和后端的 check_relay 同一条规则。 */
function isRelayAddress(text: string): boolean {
  return URL.canParse(text) && new URL(text).protocol === 'https:'
}

export function RelaySettings({ relay }: { relay: string }): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  // 选了「自己架设」、地址还没填好之前不保存，先记在这里。
  const [choosing, setChoosing] = React.useState(false)
  const [address, setAddress] = React.useState(relay)
  const [invalid, setInvalid] = React.useState(false)
  const [status, setStatus] = useSaveStatus()
  const errorId = React.useId()

  const test = useMutation({
    mutationFn: testRelay,
    onError: (error) => toastFailure({ title: t('settings.phone.relay.testFailed'), error, t })
  })
  const save = useMutation({
    mutationFn: (next: string) => updatePhoneSettings({ relay: next }),
    onMutate: () => setStatus('saving'),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: qk.phones() })
      client.setQueryData(qk.phones(), data)
      setChoosing(false)
      setStatus('saved')
    },
    onError: (error, next) => {
      if (next === '') setAddress(relay)
      setStatus('failed')
      toastFailure({ title: t('settings.phone.saveFailed'), error, t })
    }
  })
  const own = choosing || (save.isPending ? save.variables : relay) !== ''

  function choose(next: 'default' | 'own'): void {
    setInvalid(false)
    test.reset()
    setAddress('')
    setChoosing(next === 'own')
    if (next === 'default' && relay !== '') save.mutate('')
  }

  /** 地址能用才返回它。 */
  function commit(): string | null {
    const next = address.trim()
    if (next === '') return null
    if (!isRelayAddress(next)) {
      setInvalid(true)
      return null
    }
    // 点「测试连接」时，输入框失焦已经存过一次。
    if (next !== (save.isPending ? save.variables : relay)) save.mutate(next)
    return next
  }

  return (
    <>
      <div id={SETTINGS_ANCHORS.phoneRelay} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <Row
          label={t('settings.phone.relay.label')}
          helper={t('settings.phone.relay.helper')}
          status={own ? null : <SavedIndicator status={status} />}
        >
          <SettingSelect
            ariaLabel={t('settings.phone.relay.label')}
            value={own ? 'own' : 'default'}
            options={[
              { value: 'default', label: t('settings.phone.relay.default') },
              { value: 'own', label: t('settings.phone.relay.own') }
            ]}
            onChange={choose}
          />
        </Row>
      </div>
      {own ? (
        <>
          <Row
            label={t('settings.phone.relay.address')}
            htmlFor="phone-relay"
            status={<SavedIndicator status={status} />}
          >
            <Input
              id="phone-relay"
              value={address}
              placeholder="https://"
              spellCheck={false}
              aria-invalid={invalid}
              aria-describedby={invalid ? errorId : undefined}
              onChange={(event) => {
                setAddress(event.target.value)
                setInvalid(false)
                test.reset()
              }}
              onBlur={() => {
                if (address.trim() === '') setAddress(relay)
                else commit()
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter') commit()
              }}
              className="w-72"
            />
            <FieldError id={errorId} message={invalid ? t('settings.phone.relay.invalid') : null} />
          </Row>
          <Row
            label={t('settings.phone.relay.connection')}
            trailing={
              <span role="status">
                {test.data ? (
                  test.data.reachable ? (
                    t('settings.phone.relay.reachable')
                  ) : (
                    <StatusText tone="warn">{t('settings.phone.relay.unreachable')}</StatusText>
                  )
                ) : null}
              </span>
            }
          >
            <Button
              size="sm"
              variant="secondary"
              disabled={address.trim() === ''}
              pending={test.isPending}
              onClick={() => {
                const next = commit()
                if (next !== null) test.mutate(next)
              }}
            >
              {t('settings.phone.relay.test')}
            </Button>
          </Row>
        </>
      ) : null}
    </>
  )
}
