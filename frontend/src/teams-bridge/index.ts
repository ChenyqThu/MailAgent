/**
 * Electron utilityProcess entry point for the Node Teams Bridge.
 *
 * Receives the 32-byte AES-256-GCM master key and per-session local API token
 * strictly in-memory via `process.parentPort` (`init-secrets`), NEVER via CLI
 * argv or environment variables.
 */
import { randomUUID } from 'node:crypto'
import type * as http from 'node:http'

import {
  DEFAULT_TEAMS_BRIDGE_PORT,
  type BridgeToMainMessage,
  type MainToBridgeMessage,
  type TeamsAuthBrowserResult,
  type TeamsAuthScheme,
  type TeamsSessionState
} from '@shared/teamsBridgeContract'

import { clearMasterKey, setMasterKeyHex } from './auth/crypto'
import {
  setTeamsDataDir,
  unlinkDevTokenFile,
  writeDevTokenFile
} from './auth/session-store'
import {
  applyBrowserSessionResult,
  setAuthStateListener,
  setSilentBrowserRefreshHandler,
  startProactiveRefreshTimer,
  stopProactiveRefreshTimer,
  syncAuthStateFromSession
} from './auth/token-refresh'
import { startBridgeServer, setBridgeLocalToken } from './server'
import { createError, type BridgeError } from './types/errors'
import { err, ok, type Result } from './types/result'
import { setBridgeUserAgent } from './utils/api-config'
import { getScheduler } from './utils/http'
import * as log from './utils/logger'

interface ParentPortLike {
  on(event: 'message', listener: (ev: { data: unknown }) => void): void
  postMessage(msg: BridgeToMainMessage): void
  start?: () => void
}

function getParentPort(): ParentPortLike | null {
  const p = process as unknown as { parentPort?: ParentPortLike }
  if (p.parentPort && typeof p.parentPort.postMessage === 'function') {
    return p.parentPort
  }
  return null
}

const pendingBrowserRequests = new Map<
  string,
  (msg: Extract<MainToBridgeMessage, { type: 'browser-auth-result' }>) => void
>()

let activeServer: http.Server | null = null
let devTokenWritten = false

function postToParent(port: ParentPortLike | null, msg: BridgeToMainMessage): void {
  try {
    port?.postMessage(msg)
  } catch (e) {
    log.warn('index', `Failed to postMessage to main: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function requestBrowserAuth(
  port: ParentPortLike | null,
  request:
    | { type: 'request-silent-refresh'; currentState: TeamsSessionState | null; timeoutMs: number }
    | { type: 'request-interactive-login'; timeoutMs: number }
): Promise<Result<TeamsAuthBrowserResult, BridgeError>> {
  if (!port) {
    return err(createError('BROWSER_ERROR', 'Parent IPC port unavailable'))
  }
  const requestId = randomUUID()
  return new Promise<Result<TeamsAuthBrowserResult, BridgeError>>((resolve) => {
    const timer = setTimeout(() => {
      pendingBrowserRequests.delete(requestId)
      resolve(err(createError('TIMEOUT', 'Timed out waiting for Electron auth browser')))
    }, request.timeoutMs + 15_000)

    pendingBrowserRequests.set(requestId, (msg) => {
      clearTimeout(timer)
      if (msg.ok) {
        resolve(ok(msg.result))
      } else {
        resolve(err(createError(msg.code, msg.message)))
      }
    })

    if (request.type === 'request-silent-refresh') {
      postToParent(port, {
        type: 'request-silent-refresh',
        requestId,
        currentState: request.currentState,
        timeoutMs: request.timeoutMs
      })
    } else {
      postToParent(port, {
        type: 'request-interactive-login',
        requestId,
        timeoutMs: request.timeoutMs
      })
    }
  })
}

async function shutdown(): Promise<void> {
  stopProactiveRefreshTimer()
  if (devTokenWritten) {
    await unlinkDevTokenFile()
    devTokenWritten = false
  }
  if (activeServer) {
    await new Promise<void>((resolve) => {
      activeServer?.close(() => resolve())
    })
    activeServer = null
  }
  clearMasterKey()
}

export function resolveIsDevMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.TEAMS_BRIDGE_DEV_MODE === '1' ||
    (env.TEAMS_BRIDGE_DEV_MODE === undefined && env.NODE_ENV !== 'production')
  )
}

export async function bootstrapTeamsBridge(): Promise<void> {
  const dataDir = process.env.TEAMS_DATA_DIR?.trim()
  if (dataDir) {
    setTeamsDataDir(dataDir)
  }

  const parentPort = getParentPort()
  const scheme: TeamsAuthScheme =
    process.env.TEAMS_AUTH_SCHEME === 'playwright' ? 'playwright-core' : 'electron-partition'
  const isDevMode = resolveIsDevMode()

  let initialized = false

  setSilentBrowserRefreshHandler((currentState, timeoutMs) =>
    requestBrowserAuth(parentPort, { type: 'request-silent-refresh', currentState, timeoutMs })
  )

  setAuthStateListener((authState, reason) => {
    postToParent(parentPort, { type: 'auth-state-changed', authState, reason })
  })

  const startWithSecrets = async (
    msg: Extract<MainToBridgeMessage, { type: 'init-secrets' }>
  ): Promise<void> => {
    if (initialized) {
      // Allow token/key rotation if needed without restarting listener
      setMasterKeyHex(msg.masterKeyHex)
      setBridgeLocalToken(msg.localApiToken)
      if (msg.userAgent) setBridgeUserAgent(msg.userAgent)
      return
    }
    initialized = true
    setMasterKeyHex(msg.masterKeyHex)
    setBridgeLocalToken(msg.localApiToken)
    if (msg.userAgent) setBridgeUserAgent(msg.userAgent)

    if (isDevMode) {
      await writeDevTokenFile(msg.localApiToken)
      devTokenWritten = true
    }

    syncAuthStateFromSession()

    const port = Number(process.env.TEAMS_BRIDGE_PORT ?? DEFAULT_TEAMS_BRIDGE_PORT)
    const { server, port: actualPort } = await startBridgeServer({
      port,
      hooks: {
        scheme,
        requestInteractiveLogin: async () => {
          const authRes = await requestBrowserAuth(parentPort, {
            type: 'request-interactive-login',
            timeoutMs: 5 * 60 * 1000
          })
          if (!authRes.ok) return authRes
          const applied = await applyBrowserSessionResult(authRes.value, { interactive: true })
          return applied.ok ? ok(undefined) : applied
        },
        requestClearBrowserProfile: async () => {
          postToParent(parentPort, {
            type: 'request-clear-browser-profile',
            requestId: randomUUID()
          })
        }
      }
    })
    activeServer = server

    startProactiveRefreshTimer({
      isPaused: () => getScheduler().isSyncPaused()
    })

    postToParent(parentPort, { type: 'ready', port: actualPort })
  }

  if (parentPort) {
    parentPort.on('message', (ev) => {
      const msg = ev?.data as MainToBridgeMessage | undefined
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'init-secrets') {
        void startWithSecrets(msg).catch((e) => {
          log.error('index', `Failed to initialize bridge: ${e instanceof Error ? e.message : String(e)}`)
          process.exit(1)
        })
        return
      }

      if (msg.type === 'apply-browser-session') {
        void applyBrowserSessionResult(msg.result, { interactive: true }).then((res) => {
          if (!res.ok) {
            log.warn('index', `apply-browser-session failed: ${res.error.message}`)
          }
        })
        return
      }

      if (msg.type === 'browser-auth-result') {
        const resolver = pendingBrowserRequests.get(msg.requestId)
        if (resolver) {
          pendingBrowserRequests.delete(msg.requestId)
          resolver(msg)
        }
        return
      }

      if (msg.type === 'shutdown') {
        void shutdown().finally(() => process.exit(0))
      }
    })
    parentPort.start?.()
  }

  process.on('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0))
  })
  process.on('SIGINT', () => {
    void shutdown().finally(() => process.exit(0))
  })
}

if (process.env.TEAMS_BRIDGE_AUTOSTART !== '0' && !process.env.VITEST) {
  void bootstrapTeamsBridge()
}
