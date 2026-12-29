import type { ChildProcess } from 'node:child_process'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'
import {
  ProcessQueryError,
  createFrameReader,
  type DecodedResponseFrame
} from './process-query-protocol'
import { errorMessage } from '../../errors/error-message'
import {
  SPAWN_SHORTAGE,
  attachHelperListeners,
  destroyHelperChild,
  runWorkerHandshake,
  setHelperChildRef,
  spawnHelperChild,
  type ActiveLaneWorker,
  type PendingLaneRequest,
  type ProcessQueryWorkerLane,
  type WorkerLaneOptions
} from './process-query-spawn'

export type { ProcessQueryWorkerLane }

const HELLO_TIMEOUT_MS = 5_000
const IDLE_EXIT_MS = 60_000

/** Single-threaded persistent stdio helper lane with bounded abandonment on watchdog timeout. */
export function createProcessQueryWorkerLane(options: WorkerLaneOptions): ProcessQueryWorkerLane {
  const idleExitMs = options.idleExitMs ?? IDLE_EXIT_MS
  const helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS

  let generation = 0
  let nextReqId = 1
  let starting = false
  let startingSince: number | null = null
  let everReady = false
  let disposed = false
  let active: ActiveLaneWorker | null = null
  let inflight: PendingLaneRequest | null = null
  let startingReq: PendingLaneRequest | null = null
  let inflightTimer: ReturnType<typeof setTimeout> | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const queue: PendingLaneRequest[] = []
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
    setHelperChildRef(worker.child, false)
  }

  const scheduleIdleExit = (): void => {
    clearTimeout(idleTimer)
    idleTimer = undefined
    if (!active || inflight || starting || queue.length > 0) {
      return
    }
    setHelperChildRef(active.child, false)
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
      })
    }
    destroyHelperChild(worker.child, true)
    const current = inflight
    inflight = null
    if (trackOrphan) {
      current?.onStall?.()
    }
    current?.reject(error)
    if (!starting && !disposed) {
      void pump()
    }
  }

  const dispatchOnWorker = (worker: ActiveLaneWorker, req: PendingLaneRequest): void => {
    clearTimeout(idleTimer)
    idleTimer = undefined
    setHelperChildRef(worker.child, true)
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
          // Only a read can hang on a dead mount; before the greeting the program itself is at fault.
          worker.ready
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

  const consumeStdout = (worker: ActiveLaneWorker, chunk: Buffer): void => {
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
      if (!starting && !disposed && active === worker) {
        void pump()
      }
    }
  }

  const startWorker = async (): Promise<ActiveLaneWorker> => {
    if (abandonedWorkers.size >= options.maxAbandoned) {
      throw new ProcessQueryError(
        'stalled',
        `process-query ${options.name} lane at orphan cap (${abandonedWorkers.size})`,
        { atOrphanCap: true }
      )
    }
    const binaryPath = await options.resolveBinaryPath()
    if (disposed) {
      throw new ProcessQueryError('error', 'process-query lane disposed')
    }
    if (!binaryPath) {
      throw new ProcessQueryError('unavailable', 'orca-process-query is missing or not executable')
    }
    const myGen = ++generation
    const child = spawnHelperChild(binaryPath)
    const worker: ActiveLaneWorker = {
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
    try {
      await runWorkerHandshake(worker, nextReqId++, helloTimeoutMs, dispatchOnWorker, (pqErr) =>
        teardownActive(myGen, pqErr, false)
      )
    } catch (error) {
      // 'error' stays for a host short of processes, a disposed lane or a missing pipe.
      if (disposed || (error instanceof ProcessQueryError && error.message === SPAWN_SHORTAGE)) {
        throw error
      }
      throw new ProcessQueryError(
        'unavailable',
        `orca-process-query did not start: ${errorMessage(error)}`,
        { cause: error }
      )
    }
    everReady = true
    return worker
  }

  const pump = async (): Promise<void> => {
    if (inflight || starting || disposed) {
      return
    }
    const next = queue.shift()
    if (!next) {
      scheduleIdleExit()
      return
    }
    try {
      next.beforeDispatch?.()
    } catch (error) {
      next.reject(error instanceof Error ? error : new Error(String(error)))
      void pump()
      return
    }
    let worker = active
    if (!worker?.ready) {
      starting = true
      startingSince = monotonicNow()
      startingReq = next
      try {
        worker = await startWorker()
      } catch (error) {
        starting = false
        startingSince = null
        startingReq = null
        const failure =
          error instanceof ProcessQueryError
            ? error
            : new ProcessQueryError('error', 'start failed', { cause: error })
        next.reject(failure)
        if (failure.kind === 'unavailable') {
          // The reads that queued behind this start would only repeat it, one after another.
          for (const queued of queue.splice(0)) {
            queued.reject(failure)
          }
        }
        if (!disposed) {
          void pump()
        }
        return
      }
      starting = false
      startingSince = null
      startingReq = null
    }
    if (disposed || active !== worker) {
      next.reject(new ProcessQueryError('error', 'worker replaced before dispatch'))
      if (!disposed) {
        void pump()
      }
      return
    }
    dispatchOnWorker(worker, next)
  }

  const onParentExit = (): void => stopActiveGracefully()
  process.once('exit', onParentExit)

  return {
    request: (buildFrame, timeoutMs, reqOptions) =>
      new Promise<DecodedResponseFrame>((resolve, reject) => {
        if (disposed) {
          reject(new ProcessQueryError('error', 'process-query lane disposed'))
          return
        }
        const reqId = nextReqId++
        try {
          queue.push({
            reqId,
            frame: buildFrame(reqId),
            timeoutMs,
            beforeDispatch: reqOptions?.beforeDispatch,
            onStall: reqOptions?.onStall,
            resolve,
            reject
          })
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
          return
        }
        void pump()
      }),
    abandonedCount: () => abandonedWorkers.size,
    isWarmingUp: () => starting && !everReady,
    startingSince: () => startingSince,
    dispose: () => {
      disposed = true
      process.off('exit', onParentExit)
      clearTimers()
      const worker = active
      active = null
      generation += 1
      if (worker) {
        destroyHelperChild(worker.child, inflight !== null)
      }
      const err = new ProcessQueryError('error', 'process-query lane disposed')
      const current = inflight
      inflight = null
      current?.reject(err)
      const pendingStart = startingReq
      startingReq = null
      pendingStart?.reject(err)
      while (queue.length > 0) {
        queue.shift()?.reject(err)
      }
    }
  }
}
