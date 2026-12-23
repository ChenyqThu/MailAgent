// 设置 →「手机」的 REST 客户端（`/api/phones`）。整组接口只给电脑用，手机够不到。
// 除 createInvite 和 testRelay 外都返回整份状态，直接写回缓存即可。

import type {
  PhoneDto,
  PhoneInviteCreatedData,
  PhoneInviteDto,
  PhoneRelayTestData,
  PhonesData
} from '@shared/types/openapi.gen'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'

import { request } from './http_client'

export type { PhoneDto, PhoneInviteCreatedData, PhoneInviteDto, PhonesData }

const call = <T>(method: string, path = '', body?: object): Promise<T> =>
  request<T>(resolveApiBaseUrl(), method, `/phones${path}`, { body })

const one = (id: string): string => `/${encodeURIComponent(id)}`

export const getPhones = (): Promise<PhonesData> => call('GET')

/** 换一个新的二维码，旧的立即作废。连上中继才返回，最慢要等十几秒。 */
export const createInvite = (): Promise<PhoneInviteCreatedData> => call('POST', '/invite')

export const closeInvite = (): Promise<PhonesData> => call('DELETE', '/invite')

/** `digits` 是用户看到并核对过的数字，服务端据此认出点的是哪一台。 */
export const answerInvite = (allow: boolean, digits: string): Promise<PhonesData> =>
  call('POST', '/invite/answer', { allow, digits })

export const renamePhone = (id: string, name: string): Promise<PhonesData> =>
  call('PATCH', one(id), { name })

export const disconnectPhone = (id: string): Promise<PhonesData> => call('DELETE', one(id))

/** `relay` 传空串用默认的中继。 */
export const updatePhoneSettings = (patch: {
  relay?: string
  keep_awake?: boolean
}): Promise<PhonesData> => call('PATCH', '/settings', patch)

export const testRelay = (relay: string): Promise<PhoneRelayTestData> =>
  call('POST', '/relay-test', { relay })
