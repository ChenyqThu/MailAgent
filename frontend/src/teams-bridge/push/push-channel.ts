/**
 * Owns the push connection: open while Teams is signed in and not paused, closed otherwise.
 *
 * The only output is a sequence number. The sync worker polls it locally and runs a delta sync
 * when it changes, so messages still enter the database through that one path.
 */
import { acquirePushToken, getAuthState } from '../auth/token-refresh'
import { getScheduler } from '../utils/http'
import { TrouterClient } from './trouter-client'

let started = false
let client: TrouterClient | null = null
let closing: Promise<void> = Promise.resolve()
// Starts at the clock so a restarted bridge never repeats a number the worker already handled.
let seq = Date.now()

export function getPushStatus(): { connected: boolean; seq: number } {
  return { connected: client?.isConnected() ?? false, seq }
}

/**
 * Call after anything that changes the sign-in or pause state. Resolves once a connection being
 * closed has been unregistered.
 */
export async function reconcilePushChannel(): Promise<void> {
  const wanted = started && !getScheduler().isSyncPaused() && getAuthState() === 'OK'
  if (wanted && !client) {
    client = new TrouterClient({
      getToken: () => acquirePushToken(() => getScheduler().isSyncPaused()),
      onSignal: () => {
        seq += 1
      }
    })
    client.start()
  } else if (!wanted && client) {
    closing = client.stop()
    client = null
  }
  await closing
}

/** Call when the session was renewed, since a rejected push token may be accepted now. */
export function retryPushChannel(): void {
  client?.retryNow()
}

export async function startPushChannel(): Promise<void> {
  started = true
  await reconcilePushChannel()
}

export async function stopPushChannel(): Promise<void> {
  started = false
  await reconcilePushChannel()
}
