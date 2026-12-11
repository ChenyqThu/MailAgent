import { Worker } from 'node:worker_threads'

export const HEAVY_JSON_THRESHOLD_CHARS = 128 * 1024

const MAX_ESTIMATE_DEPTH = 12
const MAX_ESTIMATE_NODES = 10_000
const WORKER_TIMEOUT_MS = 5_000

const WORKER_SOURCE = `
const { parentPort } = process.getBuiltinModule('node:worker_threads');
parentPort.on('message', (msg) => {
  try {
    const json = JSON.stringify(msg.value);
    parentPort.postMessage({ id: msg.id, json });
  } catch (err) {
    parentPort.postMessage({
      id: msg.id,
      error: err && typeof err.message === 'string' ? err.message : String(err)
    });
  }
});
`

interface PendingRequest {
  resolve: (json: string) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

let sharedWorker: Worker | null = null
let nextRequestId = 1
const pending = new Map<number, PendingRequest>()

function rejectAllPending(reason: Error): void {
  for (const req of pending.values()) {
    clearTimeout(req.timer)
    req.reject(reason)
  }
  pending.clear()
}

function getOrCreateWorker(): Worker {
  if (sharedWorker) return sharedWorker
  const worker = new Worker(WORKER_SOURCE, { eval: true })
  worker.unref()
  worker.on('message', (msg: { id?: number; json?: string; error?: string }) => {
    if (typeof msg.id !== 'number') return
    const req = pending.get(msg.id)
    if (!req) return
    pending.delete(msg.id)
    clearTimeout(req.timer)
    if (typeof msg.json === 'string') {
      req.resolve(msg.json)
    } else {
      req.reject(new Error(msg.error ?? 'heavy json worker serialization failed'))
    }
  })
  worker.on('error', (err: unknown) => {
    if (sharedWorker === worker) sharedWorker = null
    rejectAllPending(err instanceof Error ? err : new Error(String(err)))
  })
  worker.on('exit', (code: number) => {
    if (sharedWorker === worker) sharedWorker = null
    rejectAllPending(new Error(`heavy json worker exited with code ${code}`))
  })
  sharedWorker = worker
  return worker
}

function postToWorker(value: unknown): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const worker = getOrCreateWorker()
    const id = nextRequestId++
    const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      pending.delete(id)
      if (sharedWorker === worker) {
        sharedWorker = null
        void worker.terminate().catch(() => undefined)
      }
      reject(new Error('heavy json worker timed out'))
    }, WORKER_TIMEOUT_MS)
    pending.set(id, { resolve, reject, timer })
    try {
      worker.postMessage({ id, value })
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/**
 * Fast bounded recursive estimate of serialized JSON character length.
 * Stops early once `limit` is reached and guards against deep/cyclic graphs.
 */
export function estimatePayloadChars(value: unknown, limit = HEAVY_JSON_THRESHOLD_CHARS): number {
  if (limit <= 0) return 0
  let total = 0
  let visited = 0
  const active = new Set<object>()

  const walk = (node: unknown, depth: number): void => {
    if (total >= limit) return
    if (node === null || node === undefined) {
      total += 4
      return
    }
    const kind = typeof node
    if (kind === 'string') {
      total += (node as string).length + 2
      return
    }
    if (kind === 'number' || kind === 'boolean' || kind === 'bigint') {
      total += 8
      return
    }
    if (kind !== 'object') return
    if (node instanceof Date) {
      total += 26
      return
    }
    if (ArrayBuffer.isView(node)) {
      total += node.byteLength * 4
      return
    }
    if (depth >= MAX_ESTIMATE_DEPTH || visited >= MAX_ESTIMATE_NODES) {
      total += 16
      return
    }
    const obj = node as object
    if (active.has(obj)) return
    visited += 1
    active.add(obj)
    if (Array.isArray(obj)) {
      total += 2
      for (let i = 0; i < obj.length; i++) {
        total += 1
        walk(obj[i], depth + 1)
        if (total >= limit) break
      }
    } else {
      total += 2
      const record = obj as Record<string, unknown>
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue
        total += key.length + 4
        if (total >= limit) break
        walk(record[key], depth + 1)
        if (total >= limit) break
      }
    }
    active.delete(obj)
  }

  walk(value, 0)
  return total
}

/**
 * Serialize `value` to JSON, offloading payloads at or above `HEAVY_JSON_THRESHOLD_CHARS`
 * onto a lazily-created singleton worker thread. Always falls back to synchronous
 * `JSON.stringify` if worker execution, cloning, or timeout fails.
 */
export async function serializeJsonOffThread(value: unknown): Promise<string> {
  if (estimatePayloadChars(value) < HEAVY_JSON_THRESHOLD_CHARS) {
    return JSON.stringify(value)
  }
  try {
    return await postToWorker(value)
  } catch {
    return JSON.stringify(value)
  }
}

export async function terminateHeavyJsonWorker(): Promise<void> {
  const worker = sharedWorker
  sharedWorker = null
  rejectAllPending(new Error('heavy json worker terminated'))
  if (worker) {
    await worker.terminate()
  }
}
