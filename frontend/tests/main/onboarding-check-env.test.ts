// 引导「检查运行环境」按平台和邮件源决定查什么：Windows 不按 macOS 判系统版本，
// 完全磁盘访问和自动化只在 macOS 上用 Mail.app 收信时查，经典版 Outlook 只在 Windows
// 上用 Outlook 收信时查。只测纯函数，不碰真实文件系统和注册表。

import { describe, expect, it } from 'vitest'

import { __test__ } from '../../src/electron/main/handlers/onboarding'

const { osStatus, extraEnvChecks } = __test__

describe('osStatus', () => {
  it('macOS 12 及以上通过，更早的版本不通过', () => {
    expect(osStatus('darwin', '21.6.0')).toBe('pass')
    expect(osStatus('darwin', '20.6.0')).toBe('fail')
  })

  it('Windows 10 / 11 通过，不按 macOS 的版本号判断', () => {
    expect(osStatus('win32', '10.0.22631')).toBe('pass')
    expect(osStatus('win32', '10.0.19045')).toBe('pass')
    expect(osStatus('win32', '6.3.9600')).toBe('fail')
  })

  it('版本号读不出来时不通过', () => {
    expect(osStatus('darwin', '')).toBe('fail')
    expect(osStatus('win32', 'x')).toBe('fail')
  })
})

describe('extraEnvChecks', () => {
  it('macOS 上用 Mail.app 收信才查完全磁盘访问和自动化', () => {
    expect(extraEnvChecks('darwin', 'applescript')).toEqual(['fda', 'automation'])
    expect(extraEnvChecks('darwin', 'davmail')).toEqual([])
  })

  it('Windows 上不查 Mail.app 的权限；用 Outlook 收信时查经典版 Outlook', () => {
    expect(extraEnvChecks('win32', 'outlook_com')).toEqual(['outlook'])
    expect(extraEnvChecks('win32', 'davmail')).toEqual([])
    expect(extraEnvChecks('win32', 'applescript')).toEqual([])
  })

  it('没传邮件源时不查附加项', () => {
    expect(extraEnvChecks('darwin', undefined)).toEqual([])
  })
})
