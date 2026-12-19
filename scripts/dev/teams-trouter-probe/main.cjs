// Teams Trouter 探针入口（Electron 主进程）。用法见同目录 README.md。
// 只读 MailAgent 的加密登录态；令牌只留在内存里，不写日志、不写回文件。
const { app, safeStorage } = require('electron')
const { execFileSync } = require('node:child_process')
const { createDecipheriv } = require('node:crypto')
const { appendFileSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { homedir, tmpdir } = require('node:os')
const { join } = require('node:path')
const { parseArgs } = require('node:util')

// 钥匙串条目按应用名查找，必须和 MailAgent 一致；userData 指到临时目录，避免碰到活数据。
app.setName('MailAgent')
app.setPath('userData', mkdtempSync(join(tmpdir(), 'teams-trouter-probe-')))

const { values: args } = parseArgs({
  args: process.argv.slice(2),
  options: {
    'i-have-user-consent': { type: 'boolean', default: false },
    out: { type: 'string' },
    minutes: { type: 'string', default: '20' },
    'drop-at-minute': { type: 'string', default: '8' },
    'drop-seconds': { type: 'string', default: '30' },
    activity: { type: 'string', default: 'inactive' },
    template: { type: 'string' }
  }
})

const TEAMS_DIR = join(homedir(), 'Library/Application Support/mailagent-frontend/teams')
const KEYCHAIN_SERVICE = 'MailAgent Safe Storage'

function readSession() {
  // 条目不存在时 safeStorage 会新建一个，所以先确认它在（这条命令不读出密钥）。
  execFileSync('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE], { stdio: 'ignore' })
  const key = Buffer.from(safeStorage.decryptString(readFileSync(join(TEAMS_DIR, 'master.key.enc'))).trim(), 'hex')
  const envelope = JSON.parse(readFileSync(join(TEAMS_DIR, 'session-state.enc'), 'utf8'))
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'))
  decipher.setAAD(Buffer.from('mailagent-teams-session-v2', 'utf8'))
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
  const text = Buffer.concat([decipher.update(Buffer.from(envelope.content, 'base64')), decipher.final()])
  return JSON.parse(text.toString('utf8'))
}

function findRefreshCredential(session) {
  let refresh = null
  let tenantId = null
  for (const origin of session.origins ?? []) {
    if (!/^https:\/\/teams\./.test(origin.origin)) continue
    for (const item of origin.localStorage ?? []) {
      let entry
      try {
        entry = JSON.parse(item.value)
      } catch {
        continue
      }
      // 两个 Teams 来源各有一份缓存，取最近更新的刷新令牌。
      if (
        entry?.credentialType === 'RefreshToken' &&
        entry.secret &&
        entry.clientId &&
        Number(entry.lastUpdatedAt ?? 0) >= Number(refresh?.lastUpdatedAt ?? 0)
      ) {
        refresh = entry
      }
      if (entry?.credentialType === 'AccessToken' && entry.realm) tenantId ??= entry.realm
    }
  }
  if (!refresh || !tenantId) throw new Error('登录态里没有可用的刷新令牌，请先在 MailAgent 里连接 Teams')
  return { refreshToken: refresh.secret, clientId: refresh.clientId, tenantId }
}

// 不申请 offline_access：只换一个短期访问令牌，不产生新的刷新令牌。
async function fetchTrouterToken({ refreshToken, clientId, tenantId }) {
  const response = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://teams.microsoft.com'
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
        scope: 'https://ic3.teams.office.com/.default'
      }),
      signal: AbortSignal.timeout(15_000)
    }
  )
  const payload = await response.json().catch(() => ({}))
  if (!response.ok || !payload.access_token) {
    const code = /AADSTS\d+/.exec(payload.error_description ?? '')?.[0] ?? payload.error ?? 'unknown'
    throw new Error(`换取访问令牌失败：HTTP ${response.status} ${code}`)
  }
  return { token: payload.access_token, expiresInSec: payload.expires_in }
}

async function main() {
  if (!args['i-have-user-consent']) throw new Error('未得到账号所有者同意，拒绝连接（需要 --i-have-user-consent）')
  if (!args.out) throw new Error('缺少 --out <日志文件>')
  if (!['inactive', 'active'].includes(args.activity)) throw new Error('--activity 只能是 inactive 或 active')
  writeFileSync(args.out, '', { mode: 0o600, flag: 'wx' })
  const log = (record) => {
    const line = JSON.stringify(record)
    appendFileSync(args.out, `${line}\n`)
    console.log(line)
  }

  await app.whenReady()
  app.dock?.hide()
  const { TrouterClient } = await import('./trouter-client.mjs')
  const { token, expiresInSec } = await fetchTrouterToken(findRefreshCredential(readSession()))
  log({ atMs: Date.now(), event: 'token', expiresInSec })

  const runMs = Number(args.minutes) * 60_000
  if (runMs > (expiresInSec - 300) * 1000) throw new Error('运行时长超过访问令牌有效期，请缩短 --minutes')

  const client = new TrouterClient({
    token,
    onEvent: log,
    activity: args.activity,
    ...(args.template ? { template: args.template } : {})
  })
  client.connect()
  const dropAtMs = Number(args['drop-at-minute']) * 60_000
  if (dropAtMs > 0 && dropAtMs < runMs) setTimeout(() => client.drop(Number(args['drop-seconds']) * 1000), dropAtMs)

  await new Promise((resolve) => {
    setTimeout(resolve, runMs)
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  const status = await client.stop()
  if (status !== null && (status < 200 || status >= 300)) throw new Error(`注销失败（HTTP ${status}），登记最多 1 小时后过期`)
}

main().then(
  () => app.exit(0),
  (error) => {
    console.error(error.message)
    app.exit(1)
  }
)
