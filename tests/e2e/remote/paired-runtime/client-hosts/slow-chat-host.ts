import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import esbuild from 'esbuild'
import { createElectronHomeIsolation } from '../../../desktop/electron-fixtures/electron-home-isolation'
import { installClaudeStubForGolden } from '../../../golden-journeys/multi-window/multi-window-bot-golden-setup'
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

export type { HistoryGate, SlowChatHostEvent, SlowChatPolicy, SubscribeGate, WorkerDockGate }

type GatePred<T> = (g: T) => boolean

export type SlowChatHost = {
  readonly pairingUrl: string
  readonly atlasSessionId: string
  readonly notebookSessionId: string
  readonly proxy: ShapedTcpProxy
  readonly events: readonly SlowChatHostEvent[]
  setPolicy: (patch: Partial<SlowChatPolicy>) => void
  setWaitingNeedsYouPill: (active: boolean) => void
  waitForHistory: (p?: GatePred<HistoryGate>, timeoutMs?: number) => Promise<HistoryGate>
  waitForSubscribe: (p?: GatePred<SubscribeGate>, timeoutMs?: number) => Promise<SubscribeGate>
  waitForWorkerDock: (p?: GatePred<WorkerDockGate>, timeoutMs?: number) => Promise<WorkerDockGate>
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
        const waiter = { predicate, resolve: (item: T) => (clearTimeout(timer), resolve(item)) }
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
  const baseDir = options?.baseDir || os.tmpdir()
  mkdirSync(baseDir, { recursive: true })
  const userDataPath = mkdtempSync(path.join(baseDir, 'orca-slow-chat-host-'))

  let child: ChildProcess | null = null
  let proxy: ShapedTcpProxy | null = null
  const send = (message: Record<string, unknown>): void => {
    if (child?.connected) {
      child.send(message)
    }
  }
  let cleanupPromise: Promise<void> | null = null
  const cleanup = (): Promise<void> =>
    (cleanupPromise ??= (async () => {
      proxy?.releasePreAuthGate()
      const proc = child
      if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
        await new Promise<void>((resolve, reject) => {
          let timer = setTimeout(() => {
            if (!proc.kill('SIGKILL')) {
              timer = setTimeout(() => reject(new Error('Slow chat host failed to exit')), 500)
            }
          }, 8_000)
          proc.once('exit', () => (clearTimeout(timer), resolve()))
          if (proc.connected) {
            // The channel can close mid-send. Only exit confirms cleanup is safe.
            proc.send({ type: 'dispose' }, () => {})
          }
        })
      }
      await proxy?.close().catch(() => undefined)
      rmSync(bundlePath, { force: true })
      rmSync(userDataPath, { recursive: true, force: true })
    })())

  try {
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

    const stub = installClaudeStubForGolden(path.join(userDataPath, 'claude-stub'))
    const { env } = createElectronHomeIsolation({
      inheritedEnv: Object.fromEntries(
        Object.entries(process.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE')
      ),
      launchEnv: { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` },
      extraEnv: { ORCA_SLOW_CHAT_USER_DATA_DIR: userDataPath },
      userDataDir: userDataPath
    })
    const proc = spawn(process.execPath, [bundlePath], {
      cwd: process.cwd(),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env
    })
    child = proc

    let stderr = ''
    proc.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))

    const events: SlowChatHostEvent[] = []
    const historyQ = createGateQueue<HistoryGate>('agentSession.history')
    const openIds = new Set<number>()
    const subscribeQ = createGateQueue<SubscribeGate>('agentSession.subscribe')
    const dockQ = createGateQueue<WorkerDockGate>('orchestration.workerDockSubscribe')

    const ready = await new Promise<{
      serverPort: number
      pairingUrl: string
      atlasSessionId: string
      notebookSessionId: string
    }>((resolve, reject) => {
      const done = (): void => (clearTimeout(timer), void proc.off('exit', onExit))
      const timer = setTimeout(
        () => reject(new Error(`Slow chat host timed out:\n${stderr}`)),
        60_000
      )
      const onExit = (code: number | null): void => (
        clearTimeout(timer),
        reject(new Error(`Slow chat host exited (${String(code)}) before ready:\n${stderr}`))
      )
      proc.on('error', (error) => (done(), reject(error)))
      proc.once('exit', onExit)
      proc.on('message', (raw: unknown) => {
        const m = asRec(raw)
        const type = str(m, 'type')
        if (type === 'ready') {
          done()
          resolve({
            serverPort: num(m, 'serverPort'),
            pairingUrl: str(m, 'pairingUrl'),
            atlasSessionId: str(m, 'atlasSessionId'),
            notebookSessionId: str(m, 'notebookSessionId')
          })
        } else if (type === 'startup_error') {
          done()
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
        } else if (type === 'subscribe.closed') {
          openIds.delete(num(m, 'id'))
        } else if (type === 'subscribe.gate') {
          const id = num(m, 'id')
          openIds.add(id)
          subscribeQ.push({
            id,
            sessionId: str(m, 'sessionId'),
            emitCurrent: (options) => send({ type: 'subscribe.emitCurrent', id, ...options }),
            emitDelta: (items) => send({ type: 'subscribe.emitDelta', id, items }),
            disconnect: () => (openIds.delete(id), send({ type: 'subscribe.disconnect', id })),
            isClosed: () => !openIds.has(id)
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

    const startedProxy = await startShapedTcpProxy({
      ...options,
      targetPort: ready.serverPort
    })
    proxy = startedProxy

    return {
      pairingUrl: rewritePairingOfferPort(ready.pairingUrl, ready.serverPort, startedProxy.port),
      atlasSessionId: ready.atlasSessionId,
      notebookSessionId: ready.notebookSessionId,
      proxy: startedProxy,
      events,
      setPolicy: (patch) => send({ type: 'setPolicy', patch }),
      setWaitingNeedsYouPill: (active) => send({ type: 'setWaitingNeedsYouPill', active }),
      waitForHistory: historyQ.wait,
      waitForSubscribe: subscribeQ.wait,
      waitForWorkerDock: dockQ.wait,
      armPreAuthDockGate: () => startedProxy.armPreAuthGate(),
      releaseAllPending: () => (
        startedProxy.releasePreAuthGate(),
        send({ type: 'releaseAllPending' })
      ),
      dispose: cleanup
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
