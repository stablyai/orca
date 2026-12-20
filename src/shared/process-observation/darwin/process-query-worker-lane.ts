import type { ChildProcess } from 'node:child_process'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'
import {
  ProcessQueryError,
  createFrameReader,
  type DecodedResponseFrame
} from './process-query-protocol'
import {
  attachHelperListeners,
  buildHandshakeFrame,
  destroyHelperChild,
  spawnHelperChild,
  verifyHandshakeResponse,
  type ProcessQueryWorkerLane,
  type WorkerLaneOptions
} from './process-query-spawn'

export type { ProcessQueryWorkerLane, WorkerLaneOptions }

const HELLO_TIMEOUT_MS = 5_000
const IDLE_EXIT_MS = 60_000
const CAP_REPROBE_MS = 30_000

type PendingRequest = {
  reqId: number
  frame: Buffer
  timeoutMs: number
  resolve: (response: DecodedResponseFrame) => void
  reject: (error: Error) => void
}

type ActiveWorker = {
  generation: number
  child: ChildProcess
  ready: boolean
  reader: ReturnType<typeof createFrameReader>
}

/** Single-threaded persistent stdio helper lane with bounded abandonment on watchdog timeout. */
export function createProcessQueryWorkerLane(options: WorkerLaneOptions): ProcessQueryWorkerLane {
  const idleExitMs = options.idleExitMs ?? IDLE_EXIT_MS
  const helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS

  let generation = 0
  let nextReqId = 1
  let starting = false
  let active: ActiveWorker | null = null
  let inflight: PendingRequest | null = null
  let inflightTimer: ReturnType<typeof setTimeout> | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let capCooldownUntil = Number.NEGATIVE_INFINITY
  const queue: PendingRequest[] = []
  const abandonedWorkers = new Set<ChildProcess>()

  const clearTimers = (): void => {
    clearTimeout(inflightTimer)
    clearTimeout(idleTimer)
    inflightTimer = undefined
    idleTimer = undefined
  }

  const stopActiveGracefully = (): void => {
    clearTimeout(idleTimer)
    idleTimer = undefined
    const worker = active
    if (!worker) {
      return
    }
    active = null
    generation += 1
    try {
      worker.child.stdin?.end()
    } catch {
      /* ignore */
    }
    worker.child.unref()
  }

  const scheduleIdleExit = (): void => {
    clearTimeout(idleTimer)
    idleTimer = undefined
    if (!active || inflight || starting || queue.length > 0) {
      return
    }
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (active && !inflight && !starting && queue.length === 0) {
        stopActiveGracefully()
      }
    }, idleExitMs)
    idleTimer.unref()
  }

  const teardownActive = (
    workerGen: number,
    error: ProcessQueryError,
    trackOrphan: boolean
  ): void => {
    if (active?.generation !== workerGen) {
      return
    }
    clearTimers()
    const worker = active
    active = null
    generation += 1
    if (trackOrphan) {
      abandonedWorkers.add(worker.child)
      worker.child.once('exit', () => {
        abandonedWorkers.delete(worker.child)
        if (abandonedWorkers.size < options.maxAbandoned) {
          capCooldownUntil = Number.NEGATIVE_INFINITY
        }
      })
    }
    destroyHelperChild(worker.child, true)
    const current = inflight
    inflight = null
    current?.reject(error)
    if (!starting) {
      void pump()
    }
  }

  const dispatchOnWorker = (worker: ActiveWorker, req: PendingRequest): void => {
    clearTimeout(idleTimer)
    idleTimer = undefined
    inflight = req
    inflightTimer = setTimeout(() => {
      inflightTimer = undefined
      if (inflight === req && active === worker) {
        teardownActive(
          worker.generation,
          new ProcessQueryError(
            'stalled',
            `process-query ${options.name} timed out after ${req.timeoutMs}ms`
          ),
          true
        )
      }
    }, req.timeoutMs)
    inflightTimer.unref()
    try {
      worker.child.stdin?.write(req.frame)
    } catch (error) {
      teardownActive(
        worker.generation,
        new ProcessQueryError('error', 'Failed to write request', { cause: error }),
        false
      )
    }
  }

  const consumeStdout = (worker: ActiveWorker, chunk: Buffer): void => {
    if (active !== worker) {
      return
    }
    let frames: DecodedResponseFrame[]
    try {
      frames = worker.reader.push(chunk)
    } catch (error) {
      const pqErr =
        error instanceof ProcessQueryError
          ? error
          : new ProcessQueryError('error', 'Malformed frame')
      teardownActive(worker.generation, pqErr, false)
      return
    }
    for (const frame of frames) {
      const current = inflight
      if (!current || frame.reqId !== current.reqId) {
        teardownActive(
          worker.generation,
          new ProcessQueryError('error', 'Unexpected response reqId'),
          false
        )
        return
      }
      clearTimeout(inflightTimer)
      inflightTimer = undefined
      inflight = null
      current.resolve(frame)
      if (!starting && active === worker) {
        void pump()
      }
    }
  }

  const startWorker = async (): Promise<ActiveWorker> => {
    if (abandonedWorkers.size >= options.maxAbandoned) {
      const now = monotonicNow()
      if (now >= capCooldownUntil) {
        capCooldownUntil = now + CAP_REPROBE_MS
      }
      throw new ProcessQueryError(
        'stalled',
        `process-query ${options.name} lane at orphan cap (${abandonedWorkers.size})`
      )
    }
    const binaryPath = await options.resolveBinaryPath()
    if (!binaryPath) {
      throw new ProcessQueryError('unavailable', 'orca-process-query binary not found')
    }
    const myGen = ++generation
    const child = spawnHelperChild(binaryPath)
    const worker: ActiveWorker = {
      generation: myGen,
      child,
      ready: false,
      reader: createFrameReader()
    }
    active = worker
    attachHelperListeners(
      child,
      () => worker.ready,
      (chunk) => consumeStdout(worker, chunk),
      (error) => teardownActive(myGen, error, false)
    )
    await new Promise<void>((resolve, reject) => {
      const reqId = nextReqId++
      dispatchOnWorker(worker, {
        reqId,
        frame: buildHandshakeFrame(reqId),
        timeoutMs: helloTimeoutMs,
        resolve: (response) => {
          try {
            verifyHandshakeResponse(response)
            worker.ready = true
            resolve()
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)))
          }
        },
        reject: (error) =>
          reject(
            error instanceof ProcessQueryError
              ? error
              : new ProcessQueryError('unavailable', 'handshake error', { cause: error })
          )
      })
    })
    return worker
  }

  const pump = async (): Promise<void> => {
    if (inflight || starting) {
      return
    }
    const next = queue.shift()
    if (!next) {
      scheduleIdleExit()
      return
    }
    let worker = active
    if (!worker?.ready) {
      starting = true
      try {
        worker = await startWorker()
      } catch (error) {
        starting = false
        next.reject(
          error instanceof ProcessQueryError
            ? error
            : new ProcessQueryError('error', 'start failed', { cause: error })
        )
        void pump()
        return
      }
      starting = false
    }
    if (active !== worker) {
      next.reject(new ProcessQueryError('error', 'worker replaced before dispatch'))
      void pump()
      return
    }
    dispatchOnWorker(worker, next)
  }

  const onParentExit = (): void => stopActiveGracefully()
  process.once('exit', onParentExit)

  return {
    request: (buildFrame, timeoutMs) =>
      new Promise<DecodedResponseFrame>((resolve, reject) => {
        const reqId = nextReqId++
        try {
          queue.push({ reqId, frame: buildFrame(reqId), timeoutMs, resolve, reject })
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
          return
        }
        void pump()
      }),
    abandonedCount: () => abandonedWorkers.size,
    dispose: () => {
      process.off('exit', onParentExit)
      clearTimers()
      stopActiveGracefully()
      const err = new ProcessQueryError('error', 'process-query lane disposed')
      const current = inflight
      inflight = null
      current?.reject(err)
      while (queue.length > 0) {
        queue.shift()?.reject(err)
      }
    }
  }
}
