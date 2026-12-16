/**
 * Teams Auth Browser abstraction (Owner Decision D1, Contract 1 §1.4).
 *
 * - Primary: Scheme A (`ElectronPartitionAuthBrowser`) using isolated Chromium partition
 *   `persist:teams-auth` (NEVER touches `persist:mailagent-browser` in `embedded_browser.ts`).
 *   Reuses `sanitizeBrowserUserAgent`, `shouldOpenAsAuthPopup`, and `parsePopupWindowSize`.
 * - Fallback Slot: Scheme B (`PlaywrightAuthBrowser`) using `playwright-core` + isolated
 *   `<userData>/teams/browser-profile/` (no full `playwright` bundle dependency).
 */
import { BrowserWindow, session } from 'electron'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import {
  TEAMS_AUTH_PARTITION,
  type SerializedCookie,
  type TeamsAuthBrowser,
  type TeamsAuthBrowserResult,
  type TeamsSessionState,
  type TeamsStorageOrigin
} from '@shared/teamsBridgeContract'

import { TEAMS_HOSTS } from '../../teams-bridge/constants'
import { decryptStorageState } from '../../teams-bridge/auth/msal-cache-crypto'
import { extractSkypeSpacesToken, extractSubstrateToken } from '../../teams-bridge/auth/token-extractor'
import {
  parsePopupWindowSize,
  sanitizeBrowserUserAgent,
  shouldOpenAsAuthPopup
} from './embedded_browser'

const TEAMS_LOGIN_URL = 'https://teams.microsoft.com/'
const MAX_AUTH_POPUPS = 4

function isTeamsHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && (TEAMS_HOSTS as readonly string[]).includes(parsed.hostname)
  } catch {
    return false
  }
}

function isLoginDomainUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (
      parsed.hostname.endsWith('.microsoftonline.com') ||
      parsed.hostname.endsWith('.microsoftonline.us') ||
      parsed.hostname === 'login.microsoftonline.com' ||
      parsed.hostname === 'login.microsoftonline.us' ||
      parsed.hostname === 'login.live.com'
    )
  } catch {
    return false
  }
}

function mapElectronSameSite(
  sameSite: Electron.Cookie['sameSite']
): SerializedCookie['sameSite'] {
  if (sameSite === 'strict') return 'Strict'
  if (sameSite === 'lax') return 'Lax'
  if (sameSite === 'no_restriction') return 'None'
  return undefined
}

function serializeElectronCookies(cookies: Electron.Cookie[]): SerializedCookie[] {
  return cookies.map((c) => {
    const rec: SerializedCookie = {
      name: c.name,
      value: c.value,
      domain: c.domain || '',
      path: c.path || '/',
      expires: typeof c.expirationDate === 'number' ? c.expirationDate : -1,
      httpOnly: Boolean(c.httpOnly),
      secure: Boolean(c.secure)
    }
    const ss = mapElectronSameSite(c.sameSite)
    if (ss) rec.sameSite = ss
    return rec
  })
}

async function readPageLocalStorage(
  wc: Electron.WebContents
): Promise<TeamsStorageOrigin | null> {
  if (wc.isDestroyed()) return null
  try {
    const raw = (await wc.executeJavaScript(
      `(() => {
        try {
          const origin = window.location.origin;
          const items = [];
          for (let i = 0; i < window.localStorage.length; i++) {
            const key = window.localStorage.key(i);
            if (key !== null) {
              items.push({ name: key, value: window.localStorage.getItem(key) ?? '' });
            }
          }
          return { origin, localStorage: items };
        } catch {
          return null;
        }
      })()`,
      true
    )) as TeamsStorageOrigin | null
    if (!raw || typeof raw.origin !== 'string' || !isTeamsHttpsUrl(raw.origin)) {
      return null
    }
    return raw
  } catch {
    return null
  }
}

function hasRequiredAuthArtifacts(
  cookies: SerializedCookie[],
  origins: TeamsStorageOrigin[],
  allowPartial: boolean
): boolean {
  const copyOrigins: TeamsStorageOrigin[] = origins.map((o) => ({
    origin: o.origin,
    localStorage: o.localStorage.map((item) => ({ ...item }))
  }))
  const tempState: TeamsSessionState = { cookies, origins: copyOrigins }
  decryptStorageState(tempState)

  const hasSubstrate = Boolean(extractSubstrateToken(tempState))
  const hasSpaces = Boolean(extractSkypeSpacesToken(tempState))
  const hasDiscover = copyOrigins.some((o) =>
    o.localStorage.some((item) => item.name.includes('DISCOVER-REGION-GTM'))
  )
  const hasSkypeCookie = cookies.some(
    (c) =>
      c.name === 'skypetoken_asm' &&
      (c.domain.includes('teams.microsoft.com') || c.domain.includes('asm.skype.com'))
  )

  if (hasSubstrate && hasDiscover && (hasSkypeCookie || hasSpaces)) {
    return true
  }
  if (allowPartial && hasSubstrate && hasSkypeCookie) {
    return true
  }
  return false
}

export class TeamsAuthError extends Error {
  readonly code: 'REAUTH_REQUIRED' | 'TIMEOUT' | 'BROWSER_ERROR'
  constructor(code: 'REAUTH_REQUIRED' | 'TIMEOUT' | 'BROWSER_ERROR', message: string) {
    super(message)
    this.code = code
  }
}

export interface ElectronPartitionAuthBrowserOptions {
  getHostWindow?: () => BrowserWindow | null
  authSession?: Electron.Session
}

/**
 * Scheme A: Electron isolated Chromium partition `persist:teams-auth`.
 */
export class ElectronPartitionAuthBrowser implements TeamsAuthBrowser {
  readonly scheme = 'electron-partition' as const
  private readonly getHostWindow: () => BrowserWindow | null
  private readonly authSessionOverride?: Electron.Session
  private activeLoginWindow: BrowserWindow | null = null

  constructor(opts: ElectronPartitionAuthBrowserOptions = {}) {
    this.getHostWindow = opts.getHostWindow ?? (() => null)
    this.authSessionOverride = opts.authSession
  }

  private getSession(): Electron.Session {
    const sess = this.authSessionOverride ?? session.fromPartition(TEAMS_AUTH_PARTITION)
    if (typeof sess.getUserAgent === 'function' && typeof sess.setUserAgent === 'function') {
      const cleanUa = sanitizeBrowserUserAgent(sess.getUserAgent())
      if (cleanUa) sess.setUserAgent(cleanUa)
    }
    return sess
  }

  getSanitizedUserAgent(): string {
    const sess = this.getSession()
    return sanitizeBrowserUserAgent(sess.getUserAgent())
  }

  private attachPopupHandlers(
    wc: Electron.WebContents,
    sess: Electron.Session,
    popups: Set<BrowserWindow>,
    parentWin: BrowserWindow,
    allowPopups: boolean
  ): void {
    wc.setWindowOpenHandler((details) => {
      if (!allowPopups) return { action: 'deny' }
      if (details.url && !/^https?:/i.test(details.url) && details.url !== 'about:blank') {
        return { action: 'deny' }
      }
      if (shouldOpenAsAuthPopup(details) && popups.size < MAX_AUTH_POPUPS) {
        const { width, height } = parsePopupWindowSize(details.features)
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: !parentWin.isDestroyed() ? parentWin : undefined,
            width,
            height,
            autoHideMenuBar: true,
            title: 'Sign in to Microsoft Teams',
            webPreferences: {
              session: sess,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              webSecurity: true,
              allowRunningInsecureContent: false
            }
          }
        }
      }
      return { action: 'deny' }
    })

    wc.on('did-create-window', (popupWin) => {
      popups.add(popupWin)
      this.attachPopupHandlers(popupWin.webContents, sess, popups, parentWin, allowPopups)
      popupWin.on('closed', () => {
        popups.delete(popupWin)
      })
    })
  }

  async interactiveLogin(opts: { timeoutMs: number }): Promise<TeamsAuthBrowserResult> {
    if (this.activeLoginWindow && !this.activeLoginWindow.isDestroyed()) {
      this.activeLoginWindow.focus()
      throw new TeamsAuthError('BROWSER_ERROR', 'Teams sign-in window is already open')
    }

    const sess = this.getSession()
    const hostWin = this.getHostWindow()
    const popups = new Set<BrowserWindow>()

    const win = new BrowserWindow({
      width: 980,
      height: 740,
      minWidth: 520,
      minHeight: 560,
      ...(hostWin && !hostWin.isDestroyed() ? { parent: hostWin, modal: false } : {}),
      title: 'Sign in to Microsoft Teams',
      autoHideMenuBar: true,
      show: true,
      webPreferences: {
        session: sess,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })
    this.activeLoginWindow = win
    this.attachPopupHandlers(win.webContents, sess, popups, win, true)

    let closedByUser = false
    win.on('closed', () => {
      closedByUser = true
      if (this.activeLoginWindow === win) this.activeLoginWindow = null
      for (const p of popups) {
        if (!p.isDestroyed()) p.close()
      }
      popups.clear()
    })

    try {
      await win.loadURL(TEAMS_LOGIN_URL)
      const deadline = Date.now() + opts.timeoutMs
      const collectedOrigins = new Map<string, TeamsStorageOrigin>()

      while (Date.now() < deadline) {
        if (closedByUser || win.isDestroyed()) {
          throw new TeamsAuthError('BROWSER_ERROR', 'Teams sign-in window was closed before completion')
        }
        const currentUrl = win.webContents.getURL()
        if (isTeamsHttpsUrl(currentUrl)) {
          const originSnap = await readPageLocalStorage(win.webContents)
          if (originSnap) {
            collectedOrigins.set(originSnap.origin, originSnap)
          }
          const cookies = serializeElectronCookies(await sess.cookies.get({}))
          const origins = [...collectedOrigins.values()]
          if (hasRequiredAuthArtifacts(cookies, origins, true)) {
            await sess.cookies.flushStore().catch(() => undefined)
            const userAgent = this.getSanitizedUserAgent()
            return { cookies, origins, userAgent }
          }
        }
        await new Promise((r) => setTimeout(r, 1000))
      }

      throw new TeamsAuthError('TIMEOUT', 'Teams sign-in timed out')
    } finally {
      if (!win.isDestroyed()) win.close()
      for (const p of popups) {
        if (!p.isDestroyed()) p.close()
      }
      popups.clear()
      if (this.activeLoginWindow === win) this.activeLoginWindow = null
    }
  }

  async silentRefresh(opts: {
    currentState: TeamsSessionState | null
    timeoutMs: number
  }): Promise<TeamsAuthBrowserResult> {
    const sess = this.getSession()
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      webPreferences: {
        session: sess,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })
    const popups = new Set<BrowserWindow>()
    this.attachPopupHandlers(win.webContents, sess, popups, win, false)

    try {
      await win.loadURL(TEAMS_LOGIN_URL)
      const deadline = Date.now() + opts.timeoutMs
      const collectedOrigins = new Map<string, TeamsStorageOrigin>()
      let accountPicked = false

      while (Date.now() < deadline) {
        if (win.isDestroyed()) {
          throw new TeamsAuthError('BROWSER_ERROR', 'Hidden refresh window closed unexpectedly')
        }
        const currentUrl = win.webContents.getURL()

        if (isLoginDomainUrl(currentUrl)) {
          const probe = (await win.webContents
            .executeJavaScript(
              `(() => {
                const bodyText = document.body?.innerText || '';
                const hasAadBlock = /AADSTS(?:53003|50076|50079|50058|70008)/.test(bodyText);
                const hasPassword = Boolean(document.querySelector('input[type="password"]'));
                const tiles = document.querySelectorAll('#tilesHolder [role="button"][data-test-id]:not([data-test-id$="-menu-dots"])');
                return { hasAadBlock, hasPassword, tileCount: tiles.length };
              })()`,
              true
            )
            .catch(() => ({ hasAadBlock: false, hasPassword: false, tileCount: 0 }))) as {
            hasAadBlock: boolean
            hasPassword: boolean
            tileCount: number
          }

          if (probe.hasAadBlock || probe.hasPassword || probe.tileCount > 1) {
            throw new TeamsAuthError(
              'REAUTH_REQUIRED',
              'Silent SSO encountered interactive login / MFA / Conditional Access prompt'
            )
          }

          if (!accountPicked && probe.tileCount === 1) {
            accountPicked = true
            await win.webContents
              .executeJavaScript(
                `document.querySelector('#tilesHolder [role="button"][data-test-id]:not([data-test-id$="-menu-dots"])')?.click()`,
                true
              )
              .catch(() => undefined)
          }
        } else if (isTeamsHttpsUrl(currentUrl)) {
          const originSnap = await readPageLocalStorage(win.webContents)
          if (originSnap) {
            collectedOrigins.set(originSnap.origin, originSnap)
          }
          const cookies = serializeElectronCookies(await sess.cookies.get({}))
          const origins = [...collectedOrigins.values()]
          if (hasRequiredAuthArtifacts(cookies, origins, false)) {
            await sess.cookies.flushStore().catch(() => undefined)
            const userAgent = this.getSanitizedUserAgent()
            return { cookies, origins, userAgent }
          }
        }

        await new Promise((r) => setTimeout(r, 800))
      }

      throw new TeamsAuthError(
        'REAUTH_REQUIRED',
        'Silent SSO did not produce refreshed Teams credentials within timeout'
      )
    } finally {
      if (!win.isDestroyed()) win.close()
    }
  }

  async clearProfile(): Promise<void> {
    const sess = this.getSession()
    await sess.clearStorageData().catch(() => undefined)
    await sess.clearCache().catch(() => undefined)
    await sess.cookies.flushStore().catch(() => undefined)
  }
}

/**
 * Scheme B fallback slot (`playwright-core` + isolated `<userData>/teams/browser-profile/`).
 * Never shares `managed_browser.py`'s browser profile.
 */
export class PlaywrightAuthBrowser implements TeamsAuthBrowser {
  readonly scheme = 'playwright-core' as const
  private readonly profileDir: string

  constructor(teamsDataDir: string) {
    this.profileDir = join(teamsDataDir, 'browser-profile')
  }

  async interactiveLogin(_opts: { timeoutMs: number }): Promise<TeamsAuthBrowserResult> {
    throw new TeamsAuthError(
      'BROWSER_ERROR',
      'Scheme B (playwright-core) is reserved as fallback; use Scheme A (electron-partition) or install playwright-core'
    )
  }

  async silentRefresh(_opts: {
    currentState: TeamsSessionState | null
    timeoutMs: number
  }): Promise<TeamsAuthBrowserResult> {
    throw new TeamsAuthError(
      'REAUTH_REQUIRED',
      'Scheme B (playwright-core) silent refresh is not active; interactive re-login required'
    )
  }

  async clearProfile(): Promise<void> {
    if (existsSync(this.profileDir)) {
      rmSync(this.profileDir, { recursive: true, force: true })
    }
  }
}

export function createTeamsAuthBrowser(opts: {
  teamsDataDir: string
  getHostWindow?: () => BrowserWindow | null
}): TeamsAuthBrowser {
  if (process.env.TEAMS_AUTH_SCHEME === 'playwright') {
    return new PlaywrightAuthBrowser(opts.teamsDataDir)
  }
  return new ElectronPartitionAuthBrowser({ getHostWindow: opts.getHostWindow })
}
