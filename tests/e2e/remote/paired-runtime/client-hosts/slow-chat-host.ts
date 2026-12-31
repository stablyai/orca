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
  readonly atlasSessionId: string
  readonly notebookSessionId: string
  readonly proxy: ShapedTcpProxy
  readonly events: readonly SlowChatHostEvent[]
  setPolicy: (patch: Partial<SlowChatPolicy>) => void
  setWaitingNeedsYouPill: (active: boolean) => void
  waitForHistory: (p?: (g: HistoryGate) => boolean, timeoutMs?: number) => Promise<HistoryGate>
  waitForSubscribe: (
    p?: (g: SubscribeGate) => boolean,
    timeoutMs?: number
  ) => Promise<SubscribeGate>
  waitForWorkerDock: (
    p?: (g: WorkerDockGate) => boolean,
    timeoutMs?: number
  ) => Promise<WorkerDockGate>
  armPreAuthDockGate: () => Promise<PreAuthGateObservation>
  releaseAllPending: () => void
  dispose: () => Promise<void>
}

const asRec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {}
const str = (r: Record<string, unknown>, k: string): string =>
  typeof r[k] === 'string' ? r[k] : ''
const num = (r: Record<string, unknown>, k: string): number => (typeof r[k] === 'number' ? r[k] : 0)

function rewritePairingOfferPort(pairingUrl: string, fromPort: number, toPort: number): string {
  const parsed = new URL(pairingUrl)
  const rawCode = parsed.searchParams.get('code')
  if (!rawCode) {
    throw new Error('Pairing URL missing code parameter')
  }
  const decoded = asRec(JSON.parse(Buffer.from(rawCode, 'base64url').toString('utf8')))
  if (typeof decoded.endpoint !== 'string') {
    throw new Error('Pairing offer missing endpoint string')
  }
  const updated = { ...decoded, endpoint: decoded.endpoint.replace(`:${fromPort}`, `:${toPort}`) }
  parsed.searchParams.set('code', Buffer.from(JSON.stringify(updated)).toString('base64url'))
  return parsed.toString()
}

function createGateQueue<T>(label: string) {
  const items: T[] = []
  const waiters: { predicate: (item: T) => boolean; resolve: (item: T) => void }[] = []
  return {
    push(item: T): void {
      items.push(item)
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i]!.predicate(item)) {
          waiters.splice(i, 1)[0]!.resolve(item)
        }
      }
    },
    wait(predicate: (item: T) => boolean = () => true, timeoutMs = 30_000): Promise<T> {
      const existing = items.find(predicate)
      if (existing) {
        return Promise.resolve(existing)
      }
      return new Promise<T>((resolve, reject) => {
        const waiter = {
          predicate,
          resolve: (item: T) => {
            clearTimeout(timer)
            resolve(item)
          }
        }
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(waiter)
          if (idx !== -1) {
            waiters.splice(idx, 1)
          }
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`))
        }, timeoutMs)
        waiters.push(waiter)
      })
    }
  }
}

export async function startSlowChatHost(options?: {
  baseDir?: string
  bytesPerSecond?: number
  oneWayLatencyMs?: number
}): Promise<SlowChatHost> {
  const outDir = path.join(process.cwd(), 'out/main')
  mkdirSync(outDir, { recursive: true })
  const bundlePath = path.join(outDir, `slow-chat-host-${randomUUID().slice(0, 8)}.cjs`)
  esbuild.buildSync({
    entryPoints: [
      path.join(
        process.cwd(),
        'tests/e2e/remote/paired-runtime/client-hosts/slow-chat-host-process.ts'
      )
    ],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    define: { 'import.meta.env': '{"MODE":"test"}' },
    tsconfig: path.join(process.cwd(), 'config/tsconfig.node.json'),
    logLevel: 'silent'
  })

  const child: ChildProcess = spawn(process.execPath, [bundlePath], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ...(options?.baseDir ? { ORCA_SLOW_CHAT_BASE_DIR: options.baseDir } : {})
    }
  })

  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))

  const events: SlowChatHostEvent[] = []
  const historyQ = createGateQueue<HistoryGate>('agentSession.history')
  const subscribeQ = createGateQueue<SubscribeGate>('agentSession.subscribe')
  const dockQ = createGateQueue<WorkerDockGate>('orchestration.workerDockSubscribe')
  const send = (message: Record<string, unknown>): void => {
    if (child.connected) {
      child.send(message)
    }
  }

  const ready = await new Promise<{
    serverPort: number
    pairingUrl: string
    atlasSessionId: string
    notebookSessionId: string
  }>((resolve, reject) => {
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
      const m = asRec(raw)
      const type = str(m, 'type')
      if (type === 'ready') {
        clearTimeout(timer)
        child.off('exit', onExit)
        resolve({
          serverPort: num(m, 'serverPort'),
          pairingUrl: str(m, 'pairingUrl'),
          atlasSessionId: str(m, 'atlasSessionId'),
          notebookSessionId: str(m, 'notebookSessionId')
        })
      } else if (type === 'startup_error') {
        clearTimeout(timer)
        child.off('exit', onExit)
        reject(new Error(`Slow chat host startup failed: ${str(m, 'message')}\n${stderr}`))
      } else if (type === 'host.event') {
        events.push({
          at: num(m, 'at'),
          event: str(m, 'event'),
          ...(m.detail ? { detail: asRec(m.detail) } : {})
        })
      } else if (type === 'history.gate') {
        const id = num(m, 'id')
        historyQ.push({
          id,
          sessionId: str(m, 'sessionId'),
          direction: str(m, 'direction'),
          segment: num(m, 'segment'),
          release: () => send({ type: 'history.release', id })
        })
      } else if (type === 'subscribe.gate') {
        const id = num(m, 'id')
        let closed = false
        subscribeQ.push({
          id,
          sessionId: str(m, 'sessionId'),
          emitCurrent: (o) =>
            send({
              type: 'subscribe.emitCurrent',
              id,
              ...(o?.withWorkerDock !== undefined ? { withWorkerDock: o.withWorkerDock } : {})
            }),
          emitDelta: () => send({ type: 'subscribe.emitDelta', id }),
          disconnect: () => ((closed = true), send({ type: 'subscribe.disconnect', id })),
          isClosed: () => closed
        })
      } else if (type === 'workerDock.gate') {
        const attempt = num(m, 'attempt')
        dockQ.push({
          attempt,
          emitRunningWorkers: (count = 3) =>
            send({ type: 'workerDock.emitRunningWorkers', attempt, count }),
          close: () => send({ type: 'workerDock.close', attempt })
        })
      }
    })
  })

  const proxy = await startShapedTcpProxy({
    targetPort: ready.serverPort,
    bytesPerSecond: options?.bytesPerSecond ?? 350_000,
    oneWayLatencyMs: options?.oneWayLatencyMs ?? 110
  })

  return {
    pairingUrl: rewritePairingOfferPort(ready.pairingUrl, ready.serverPort, proxy.port),
    atlasSessionId: ready.atlasSessionId,
    notebookSessionId: ready.notebookSessionId,
    proxy,
    events,
    setPolicy: (patch) => send({ type: 'setPolicy', patch }),
    setWaitingNeedsYouPill: (active) => send({ type: 'setWaitingNeedsYouPill', active }),
    waitForHistory: historyQ.wait,
    waitForSubscribe: subscribeQ.wait,
    waitForWorkerDock: dockQ.wait,
    armPreAuthDockGate: () => proxy.armPreAuthGate(),
    releaseAllPending: () => (proxy.releasePreAuthGate(), send({ type: 'releaseAllPending' })),
    async dispose() {
      proxy.releasePreAuthGate()
      send({ type: 'dispose' })
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve()
          return
        }
        const timer = setTimeout(() => (child.kill('SIGKILL'), resolve()), 8_000)
        child.once('exit', () => (clearTimeout(timer), resolve()))
      })
      await proxy.close()
      rmSync(bundlePath, { force: true })
    }
  }
}
