import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import {
  DEADLINE_PASSED,
  createSettleNotifier,
  monotonicNow,
  type Settled
} from '../../concurrency/deadline-settle-notifier'

/** Every setuid /bin/ps the in-process reader still needs runs through a fork budget: fallbacks while the reader is
 * down (stalled pool, rejecting addon), forced subprocess captures, and argv recovery for other users' processes.
 * Without one, each poller forks its own ps per poll per stream, the rate #31783 removed. */

type Complete<T> = { [K in keyof Required<T>]: T[K] }

type Flight = {
  /** Creation order; a flight serves only requests registered at or before it, so its ps started after them. */
  sequence: number
  isSubmitted: () => boolean
  wait: (deadline: number) => Promise<Settled<BudgetedPsResult> | typeof DEADLINE_PASSED>
}

type Spec = { args: readonly string[]; env: NodeJS.ProcessEnv; maxOutputBytes?: number }

/** `spawnedAtMs` (monotonic): when this ps started, so what it read is no older; absent when it never ran. */
export type BudgetedPsResult = ProcessResult & { spawnedAtMs?: number }

/** Requests for one invocation waiting on a token; served together, in the order their invocation first queued. */
type Queued = { spec: Spec; waiters: Map<() => void, number> }

const TIMED_OUT: ProcessResult = {
  code: null,
  signal: 'SIGTERM',
  stdout: '',
  stderr: '',
  timedOut: true,
  outputTruncated: false
}

const FLIGHT_LIMIT = 64
// Cap live unexited fallback /bin/ps children so a hung FUSE/NFS mount cannot exhaust maxprocperuid.
const MAX_LIVE_FALLBACK_PS = 4
let nextSequence = 0
let liveFallbackPs = 0

/** Register before any in-process attempt: only a ps spawned from now on may answer this request. */
export function registerPsFallbackRequest(): number {
  return nextSequence
}

// ps output follows its locale, zone and (without -ww) width, so only identically shaped invocations share a run.
function flightKey(spec: Spec): string {
  const { env } = spec
  return JSON.stringify([
    spec.args,
    [
      env.LC_ALL ?? null,
      env.LC_CTYPE ?? null,
      env.LC_TIME ?? null,
      env.LANG ?? null,
      env.TZ ?? null,
      env.COLUMNS ?? null
    ],
    spec.maxOutputBytes ?? null
  ])
}

function withSpawnedAtMs(result: ProcessResult, spawnedAtMs: number): Complete<BudgetedPsResult> {
  return {
    code: result.code,
    signal: result.signal,
    stdout: result.stdout,
    stdoutBytes: result.stdoutBytes,
    stderr: result.stderr,
    stderrBytes: result.stderrBytes,
    timedOut: result.timedOut,
    outputTruncated: result.outputTruncated,
    stdoutTruncated: result.stdoutTruncated,
    stderrTruncated: result.stderrTruncated,
    spawnedAtMs
  }
}

function withoutSpawnedAtMs(result: BudgetedPsResult): Complete<ProcessResult> {
  return {
    code: result.code,
    signal: result.signal,
    stdout: result.stdout,
    stdoutBytes: result.stdoutBytes,
    stderr: result.stderr,
    stderrBytes: result.stderrBytes,
    timedOut: result.timedOut,
    outputTruncated: result.outputTruncated,
    stdoutTruncated: result.stdoutTruncated,
    stderrTruncated: result.stderrTruncated
  }
}

type PsForkBudget = {
  /** `background` (a display poll) queues behind interactive and fresh readers, so polls cannot run them past deadline. */
  run: (
    spec: Spec,
    registeredSequence: number,
    deadline: number,
    background: boolean
  ) => Promise<BudgetedPsResult>
  reset: () => void
}

function createPsForkBudget(burst: number, refillMs: number): PsForkBudget {
  // Keeps each invocation's latest flight, finished or not, for requests that queued meanwhile.
  const flights = new Map<string, Flight>()
  // [interactive, background]; within a queue insertion order is service order, so no invocation takes every token.
  const queues = [new Map<string, Queued>(), new Map<string, Queued>()] as const
  const queued = (): number => queues[0].size + queues[1].size
  let tokens = burst
  let refilledAtMs = Number.NEGATIVE_INFINITY
  let grantTimer: ReturnType<typeof setTimeout> | undefined

  const refill = (now: number): void => {
    tokens = Math.min(burst, tokens + Math.max(0, now - refilledAtMs) / refillMs)
    refilledAtMs = now
  }

  const submit = (key: string, spec: Spec, timeoutMs: number): void => {
    const submission = { submitted: false }
    const pending = new Promise<BudgetedPsResult>((resolve, reject) => {
      // A microtask later, so requests registered in the same turn share this ps.
      queueMicrotask(() => {
        submission.submitted = true
        if (liveFallbackPs >= MAX_LIVE_FALLBACK_PS) {
          resolve(TIMED_OUT)
          return
        }
        liveFallbackPs += 1
        let released = false
        const releaseSlot = (): void => {
          if (!released) {
            released = true
            liveFallbackPs -= 1
          }
        }
        const spawnedAtMs = monotonicNow()
        const processSpec =
          spec.maxOutputBytes === undefined
            ? {
                program: '/bin/ps',
                args: [...spec.args],
                env: spec.env,
                timeoutMs,
                onChildTerminated: releaseSlot
              }
            : {
                program: '/bin/ps',
                args: [...spec.args],
                env: spec.env,
                timeoutMs,
                onChildTerminated: releaseSlot,
                maxOutputBytes: spec.maxOutputBytes
              }
        runProcess(processSpec).then(
          (result) => {
            if (!result.timedOut) {
              releaseSlot()
            }
            resolve(withSpawnedAtMs(result, spawnedAtMs))
          },
          (error) => {
            releaseSlot()
            reject(error)
          }
        )
      })
    })
    flights.delete(key)
    for (const oldest of flights.keys()) {
      if (flights.size < FLIGHT_LIMIT) {
        break
      }
      flights.delete(oldest)
    }
    flights.set(key, {
      sequence: nextSequence++,
      isSubmitted: () => submission.submitted,
      wait: createSettleNotifier(pending)
    })
  }

  const grant = (): void => {
    grantTimer = undefined
    const now = monotonicNow()
    refill(now)
    for (const queue of queues) {
      for (const [key, entry] of queue) {
        if (tokens < 1) {
          break
        }
        queue.delete(key)
        const latest = Math.max(...entry.waiters.values())
        if (entry.waiters.size === 0 || latest <= now) {
          continue
        }
        tokens -= 1
        submit(key, entry.spec, Math.floor(latest - now))
        for (const wake of entry.waiters.keys()) {
          wake()
        }
      }
    }
    if (queued() > 0) {
      grantTimer = setTimeout(grant, Math.ceil((1 - tokens) * refillMs))
    }
  }

  const run = async (
    spec: Spec,
    registeredSequence: number,
    deadline: number,
    background: boolean
  ): Promise<BudgetedPsResult> => {
    const key = flightKey(spec)
    const ahead = (): number => (background ? queued() : queues[0].size)
    for (;;) {
      const flight = flights.get(key)
      if (flight && (!flight.isSubmitted() || flight.sequence >= registeredSequence)) {
        const settled = await flight.wait(deadline)
        if (settled === DEADLINE_PASSED) {
          return TIMED_OUT
        }
        if (!settled.ok) {
          throw settled.error
        }
        return settled.value
      }
      const now = monotonicNow()
      if (deadline <= now) {
        return TIMED_OUT
      }
      refill(now)
      if (ahead() === 0 && tokens >= 1) {
        tokens -= 1
        submit(key, spec, Math.floor(deadline - now))
        continue
      }
      const served = await new Promise<boolean>((resolve) => {
        // One entry per invocation: an interactive request promotes a queued poll's, a poll joins an interactive one.
        const [interactive, polls] = queues
        const entry = interactive.get(key) ?? polls.get(key) ?? { spec, waiters: new Map() }
        if (!background) {
          polls.delete(key)
          interactive.set(key, entry)
        } else if (!interactive.has(key)) {
          polls.set(key, entry)
        }
        const timer = setTimeout(
          () => {
            entry.waiters.delete(wake)
            resolve(false)
          },
          Math.max(0, deadline - now)
        )
        const wake = (): void => {
          clearTimeout(timer)
          resolve(true)
        }
        entry.waiters.set(wake, deadline)
        grantTimer ??= setTimeout(grant, Math.ceil((1 - tokens) * refillMs))
      })
      if (!served) {
        return TIMED_OUT
      }
    }
  }

  return {
    run,
    reset: () => {
      clearTimeout(grantTimer)
      grantTimer = undefined
      flights.clear()
      queues.forEach((queue) => queue.clear())
      tokens = burst
      refilledAtMs = Number.NEGATIVE_INFINITY
    }
  }
}

// While the reader is down: a burst of 4 forks, then one a second, however many streams poll.
const fallbackBudget = createPsForkBudget(4, 1_000)
// argv only setuid ps can read (sudo/su in a pane): a burst of 2, then one every 2s.
const argvRecoveryBudget = createPsForkBudget(2, 2_000)

/** /bin/ps for a request registered at `registeredSequence`, sharing a run begun after it; times out like a killed ps
 * when neither a shared run nor a fork token arrives before `deadline`. */
export function runPsFallback(
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; maxOutputBytes?: number },
  registeredSequence: number,
  deadline: number,
  background = false
): Promise<ProcessResult> {
  return fallbackBudget
    .run(
      { args, env: options.env, maxOutputBytes: options.maxOutputBytes },
      registeredSequence,
      deadline,
      background
    )
    .then(withoutSpawnedAtMs)
}

/** `ps -o pid=,command= -p …` for argv the in-process reader could not read, under its own smaller budget. */
export function runArgvRecoveryPs(
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; maxOutputBytes?: number },
  deadline: number,
  background: boolean
): Promise<BudgetedPsResult> {
  return argvRecoveryBudget.run(
    { args, env: options.env, maxOutputBytes: options.maxOutputBytes },
    registerPsFallbackRequest(),
    deadline,
    background
  )
}
