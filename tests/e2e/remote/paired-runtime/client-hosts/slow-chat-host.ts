// Test-owned paired OrcaRuntimeRpcServer controller behind ShapedTcpProxy for slow Home Chat E2E.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import esbuild from 'esbuild'
import {
  startShapedTcpProxy,
  type PreAuthGateObservation,
  type ShapedTcpProxy
} from './shaped-tcp-proxy'
import type {
  HistoryGate,
  SlowChatHostEvent,
  SlowChatPolicy,
  SubscribeGate,
  WorkerDockGate
} from './slow-chat-journal-seed'

export type {
  HistoryGate,
  SlowChatHostEvent,
  SlowChatPolicy,
  SubscribeGate,
  WorkerDockGate
} from './slow-chat-journal-seed'

export type SlowChatHost = {
  readonly pairingUrl: string
  readonly atlasBotId: string
  readonly atlasSessionId: string
  readonly notebookBotId: string
  readonly notebookSessionId: string
  readonly epoch: string
  readonly tipSequence: number
  readonly proxy: ShapedTcpProxy
  readonly events: readonly SlowChatHostEvent[]
  setPolicy: (patch: Partial<SlowChatPolicy>) => void
  getPolicy: () => SlowChatPolicy
  /** Toggles the offscreen Needs-you bot item backing the real NativeChatNeedsYouIsland pill. */
  setWaitingNeedsYouPill: (active: boolean) => void
  waitForHistory: (
    predicate?: (gate: HistoryGate) => boolean,
    timeoutMs?: number
  ) => Promise<HistoryGate>
  waitForSubscribe: (
    predicate?: (gate: SubscribeGate) => boolean,
    timeoutMs?: number
  ) => Promise<SubscribeGate>
  waitForWorkerDock: (
    predicate?: (gate: WorkerDockGate) => boolean,
    timeoutMs?: number
  ) => Promise<WorkerDockGate>
  armPreAuthDockGate: () => Promise<PreAuthGateObservation>
  releaseAllPending: () => void
  dispose: () => Promise<void>
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value))
  }
  return {}
}

function readString(record: Record<string, unknown>, key: string): string {
  const val = record[key]
  return typeof val === 'string' ? val : ''
}

function readNumber(record: Record<string, unknown>, key: string): number {
  const val = record[key]
  return typeof val === 'number' ? val : 0
}

function rewritePairingOfferPort(pairingUrl: string, fromPort: number, toPort: number): string {
  const parsed = new URL(pairingUrl)
  const rawCode = parsed.searchParams.get('code')
  if (!rawCode) {
    throw new Error('Pairing URL missing code parameter')
  }
  const decoded: unknown = JSON.parse(Buffer.from(rawCode, 'base64url').toString('utf8'))
  if (
    !decoded ||
    typeof decoded !== 'object' ||
    Array.isArray(decoded) ||
    !('endpoint' in decoded) ||
    typeof decoded.endpoint !== 'string'
  ) {
    throw new Error('Pairing offer missing endpoint string')
  }
  const updated = { ...decoded, endpoint: decoded.endpoint.replace(`:${fromPort}`, `:${toPort}`) }
  parsed.searchParams.set('code', Buffer.from(JSON.stringify(updated)).toString('base64url'))
  return parsed.toString()
}

type Waiter<T> = { predicate: (item: T) => boolean; resolve: (item: T) => void }

function notifyWaiters<T>(list: T[], waiters: Waiter<T>[], item: T): void {
  list.push(item)
  for (let i = waiters.length - 1; i >= 0; i -= 1) {
    if (waiters[i]!.predicate(item)) {
      waiters.splice(i, 1)[0]!.resolve(item)
    }
  }
}

function waitFromQueue<T>(
  list: T[],
  waiters: Waiter<T>[],
  predicate: (item: T) => boolean,
  timeoutMs: number,
  label: string
): Promise<T> {
  const existing = list.find(predicate)
  if (existing) {
    return Promise.resolve(existing)
  }
  return new Promise<T>((resolve, reject) => {
    const waiter: Waiter<T> = {
      predicate,
      resolve: (item) => {
        clearTimeout(timer)
        resolve(item)
      }
    }
    const timer = setTimeout(() => {
      const index = waiters.indexOf(waiter)
      if (index !== -1) {
        waiters.splice(index, 1)
      }
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`))
    }, timeoutMs)
    waiters.push(waiter)
  })
}

export async function startSlowChatHost(options?: {
  baseDir?: string
  bytesPerSecond?: number
  oneWayLatencyMs?: number
}): Promise<SlowChatHost> {
  const hostEntry = path.join(
    process.cwd(),
    'tests',
    'e2e',
    'remote',
    'paired-runtime',
    'client-hosts',
    'slow-chat-host-process.ts'
  )
  // Place bundle beside built main worker entries (e.g. journal-sql-worker-entry.js).
  const outDir = path.join(process.cwd(), 'out', 'main')
  mkdirSync(outDir, { recursive: true })
  const bundlePath = path.join(outDir, `slow-chat-host-${randomUUID().slice(0, 8)}.cjs`)
  esbuild.buildSync({
    entryPoints: [hostEntry],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    define: { 'import.meta.env': '{"MODE":"test"}' },
    tsconfig: path.join(process.cwd(), 'config', 'tsconfig.node.json'),
    logLevel: 'silent'
  })

  // Spawn bundled host in Node so Playwright's CJS loader stays isolated from main ESM modules.
  const child: ChildProcess = spawn(process.execPath, [bundlePath], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ...(options?.baseDir ? { ORCA_SLOW_CHAT_BASE_DIR: options.baseDir } : {})
    }
  })

  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })

  const events: SlowChatHostEvent[] = []
  let policy: SlowChatPolicy = {
    gated: false,
    includeWorkerDockOnCurrent: false,
    gateTailHistory: false
  }
  const historyGates: HistoryGate[] = []
  const subscribeGates: SubscribeGate[] = []
  const workerDockGates: WorkerDockGate[] = []
  const historyWaiters: Waiter<HistoryGate>[] = []
  const subscribeWaiters: Waiter<SubscribeGate>[] = []
  const workerDockWaiters: Waiter<WorkerDockGate>[] = []

  const sendToHost = (message: Record<string, unknown>): void => {
    if (child.connected) {
      child.send(message)
    }
  }

  type ReadyPayload = {
    serverPort: number
    pairingUrl: string
    atlasBotId: string
    atlasSessionId: string
    notebookBotId: string
    notebookSessionId: string
    epoch: string
    tipSequence: number
  }

  const ready = await new Promise<ReadyPayload>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Slow chat host timed out starting:\n${stderr}`))
    }, 60_000)

    const onExit = (code: number | null): void => {
      clearTimeout(timer)
      reject(new Error(`Slow chat host exited (${String(code)}) before ready:\n${stderr}`))
    }
    child.once('exit', onExit)

    child.on('message', (raw: unknown) => {
      const msg = asRecord(raw)
      const type = readString(msg, 'type')
      if (type === 'ready') {
        clearTimeout(timer)
        child.off('exit', onExit)
        resolve({
          serverPort: readNumber(msg, 'serverPort'),
          pairingUrl: readString(msg, 'pairingUrl'),
          atlasBotId: readString(msg, 'atlasBotId'),
          atlasSessionId: readString(msg, 'atlasSessionId'),
          notebookBotId: readString(msg, 'notebookBotId'),
          notebookSessionId: readString(msg, 'notebookSessionId'),
          epoch: readString(msg, 'epoch'),
          tipSequence: readNumber(msg, 'tipSequence')
        })
      } else if (type === 'startup_error') {
        clearTimeout(timer)
        child.off('exit', onExit)
        reject(new Error(`Slow chat host startup failed: ${readString(msg, 'message')}\n${stderr}`))
      } else if (type === 'host.event') {
        const detail = msg.detail ? asRecord(msg.detail) : undefined
        events.push({
          at: readNumber(msg, 'at'),
          event: readString(msg, 'event'),
          ...(detail ? { detail } : {})
        })
      } else if (type === 'history.gate') {
        const id = readNumber(msg, 'id')
        const anchor = typeof msg.anchorSequence === 'number' ? msg.anchorSequence : null
        notifyWaiters(historyGates, historyWaiters, {
          id,
          sessionId: readString(msg, 'sessionId'),
          direction: readString(msg, 'direction'),
          segment: readNumber(msg, 'segment'),
          anchorSequence: anchor,
          receivedAt: readNumber(msg, 'receivedAt'),
          release: () => sendToHost({ type: 'history.release', id }),
          reject: (error) => sendToHost({ type: 'history.reject', id, message: error.message })
        })
      } else if (type === 'subscribe.gate') {
        const id = readNumber(msg, 'id')
        const cursorSeq = typeof msg.cursorSequence === 'number' ? msg.cursorSequence : null
        let closed = false
        notifyWaiters(subscribeGates, subscribeWaiters, {
          id,
          sessionId: readString(msg, 'sessionId'),
          cursorSequence: cursorSeq,
          receivedAt: readNumber(msg, 'receivedAt'),
          emitCurrent: (opts) =>
            sendToHost({
              type: 'subscribe.emitCurrent',
              id,
              ...(opts?.withWorkerDock !== undefined ? { withWorkerDock: opts.withWorkerDock } : {})
            }),
          emitDelta: () => sendToHost({ type: 'subscribe.emitDelta', id }),
          disconnect: () => {
            closed = true
            sendToHost({ type: 'subscribe.disconnect', id })
          },
          isClosed: () => closed
        })
      } else if (type === 'workerDock.gate') {
        const attempt = readNumber(msg, 'attempt')
        notifyWaiters(workerDockGates, workerDockWaiters, {
          attempt,
          party: readString(msg, 'party'),
          includeRows: msg.includeRows === true,
          receivedAt: readNumber(msg, 'receivedAt'),
          emitRunningWorkers: (count = 3) =>
            sendToHost({ type: 'workerDock.emitRunningWorkers', attempt, count }),
          close: () => sendToHost({ type: 'workerDock.close', attempt })
        })
      }
    })
  })

  const proxy = await startShapedTcpProxy({
    targetPort: ready.serverPort,
    bytesPerSecond: options?.bytesPerSecond ?? 350_000,
    oneWayLatencyMs: options?.oneWayLatencyMs ?? 110
  })
  const pairingUrl = rewritePairingOfferPort(ready.pairingUrl, ready.serverPort, proxy.port)

  return {
    pairingUrl,
    atlasBotId: ready.atlasBotId,
    atlasSessionId: ready.atlasSessionId,
    notebookBotId: ready.notebookBotId,
    notebookSessionId: ready.notebookSessionId,
    epoch: ready.epoch,
    tipSequence: ready.tipSequence,
    proxy,
    events,
    setPolicy(patch) {
      policy = { ...policy, ...patch }
      sendToHost({ type: 'setPolicy', patch })
    },
    getPolicy: () => ({ ...policy }),
    setWaitingNeedsYouPill(active: boolean) {
      sendToHost({ type: 'setWaitingNeedsYouPill', active })
    },
    waitForHistory: (predicate = () => true, timeoutMs = 30_000) =>
      waitFromQueue(historyGates, historyWaiters, predicate, timeoutMs, 'agentSession.history'),
    waitForSubscribe: (predicate = () => true, timeoutMs = 30_000) =>
      waitFromQueue(
        subscribeGates,
        subscribeWaiters,
        predicate,
        timeoutMs,
        'agentSession.subscribe'
      ),
    waitForWorkerDock: (predicate = () => true, timeoutMs = 30_000) =>
      waitFromQueue(
        workerDockGates,
        workerDockWaiters,
        predicate,
        timeoutMs,
        'orchestration.workerDockSubscribe'
      ),
    armPreAuthDockGate: () => proxy.armPreAuthGate(),
    releaseAllPending() {
      proxy.releasePreAuthGate()
      sendToHost({ type: 'releaseAllPending' })
    },
    async dispose() {
      proxy.releasePreAuthGate()
      sendToHost({ type: 'dispose' })
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve()
          return
        }
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          resolve()
        }, 8_000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      await proxy.close()
      rmSync(bundlePath, { force: true })
    }
  }
}
