import { z } from 'zod'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from './dispatch-circuit-breaker'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  MAX_TRACE_TIME_MS,
  ORCHESTRATION_TRACE_DISPATCH_LIMIT,
  ORCHESTRATION_TRACE_RUN_ID
} from './orchestration-run-pagination'

export function compatibleOutcome(status: unknown, worker: unknown) {
  return (
    (worker !== 'succeeded' || status === 'completed') &&
    (worker !== 'failed' || status !== 'completed')
  )
}

export const RunTrace = lazyZodSchema(() => {
  const timestamp = z.number().int().positive().max(MAX_TRACE_TIME_MS)
  const id = z.string().regex(/^ctx_[a-f0-9]{12}$/)
  const attempt = z.object({
    taskId: z.string().regex(/^task_[a-f0-9]{12}$/),
    dispatchId: id,
    retryOf: id.nullable(),
    creator: id.nullable(),
    followUpOf: id.nullable(),
    startMs: timestamp,
    endMs: timestamp,
    startRounded: z.boolean(),
    endRounded: z.boolean(),
    taskStatus: z.enum(['pending', 'ready', 'dispatched', 'completed', 'failed', 'blocked']),
    dispatchStatus: z.enum(['completed', 'failed', 'circuit_broken']),
    workerState: z.enum(['succeeded', 'failed', 'abandoned', 'stopped'])
  })
  return z
    .object({
      runId: z.string().regex(ORCHESTRATION_TRACE_RUN_ID),
      active: z.boolean(),
      retained: z.number().int().positive().max(ORCHESTRATION_TRACE_DISPATCH_LIMIT),
      activeCount: z.number().int().nonnegative().max(ORCHESTRATION_TRACE_DISPATCH_LIMIT),
      incomplete: z.boolean(),
      remote: z.boolean(),
      remoteHeld: z.boolean().optional(),
      removed: z.boolean(),
      attempts: z.array(attempt).min(1).max(ORCHESTRATION_TRACE_DISPATCH_LIMIT)
    })
    .refine(({ attempts, active, retained, activeCount, incomplete }) => {
      const owners = new Map(attempts.map((row) => [row.dispatchId, row.taskId]))
      return (
        owners.size === attempts.length &&
        active === activeCount > 0 &&
        attempts.length + activeCount <= retained &&
        (incomplete || attempts.length === retained) &&
        attempts.every((row) => {
          return (
            (!row.retryOf || !owners.has(row.retryOf) || owners.get(row.retryOf) === row.taskId) &&
            row.startMs <= row.endMs &&
            (!row.startRounded || row.startMs % 1000 === 0) &&
            (!row.endRounded || row.endMs % 1000 === 0) &&
            compatibleOutcome(row.dispatchStatus, row.workerState)
          )
        })
      )
    })
})
export type RunTraceAttempt = z.infer<typeof RunTrace>['attempts'][number]

export type RunTraceClock = {
  previousOwner: string | undefined
  lastHandover: number
  worker: number
  workerUpper: number
  revoked: number
  custody: number
  authorityUpper: number
  claim: number
  claimUpper: number
  taskUpper: number
}

function checkLinks(
  attempts: readonly RunTraceAttempt[],
  childStarts: Map<string, number>,
  clocks?: readonly RunTraceClock[]
) {
  type Prior = RunTraceAttempt & {
    previousOwner: Prior | undefined
    earliestEnd: number
    possibleFailures: number
    creatorFrom: number
    creatorUntil: number
  }
  const earlier = new Map<string, Prior>()
  const latest = new Map<string, Prior>()
  const followed = new Set<string>()
  const settled = new Set<Prior>()
  let earliestStart = 0
  let changed = false
  for (const [index, row] of attempts.entries()) {
    const clock = clocks?.[index]
    const previous = latest.get(row.taskId)
    const owner = clock?.previousOwner !== undefined ? earlier.get(clock.previousOwner) : undefined
    const possibleFailures =
      (previous?.possibleFailures ?? 0) +
      Number(row.workerState !== 'stopped' && row.dispatchStatus !== 'completed')
    const origin = row.creator ? earlier.get(row.creator) : undefined
    const from = row.followUpOf ? earlier.get(row.followUpOf) : undefined
    // Retry, follow-up or delegation proves settlement of earlier owners even in the same millisecond.
    for (let prior of [previous, from, origin?.previousOwner]) {
      while (prior && !settled.has(prior)) {
        settled.add(prior)
        prior = prior.previousOwner
      }
    }
    const ready = Math.max(earliestStart, origin?.creatorFrom ?? 0, from?.earliestEnd ?? 0)
    const earliest = Math.max(ready, clock?.claim ?? 0, row.startMs, previous?.earliestEnd ?? 0)
    const worker = Math.max(earliest, clock?.worker ?? 0)
    const creatorFrom = Math.max(worker, clock?.custody ?? 0, owner?.earliestEnd ?? 0)
    const creatorUntil = Math.min(
      row.endMs + (row.endRounded ? 999 : 0),
      clock?.authorityUpper ?? Infinity
    )
    if (
      (clock?.previousOwner !== undefined && !owner) ||
      (clock && (worker > clock.workerUpper || creatorFrom > clock.lastHandover)) ||
      (clock && from && ready > clock.taskUpper) ||
      earliest > (clock?.claimUpper ?? row.startMs + (row.startRounded ? 999 : 0)) ||
      creatorFrom > creatorUntil ||
      row.taskStatus === 'dispatched' ||
      (row.dispatchStatus === 'circuit_broken' &&
        (row.workerState === 'stopped' || possibleFailures < DISPATCH_CIRCUIT_BREAK_FAILURES)) ||
      (previous?.dispatchId ?? null) !== row.retryOf ||
      (previous &&
        (previous.dispatchStatus === 'circuit_broken' || previous.workerState === 'succeeded')) ||
      (row.followUpOf && (!from || previous || followed.has(row.followUpOf))) ||
      (row.creator &&
        (!origin ||
          origin.taskId === row.taskId ||
          settled.has(origin) ||
          worker > origin.creatorUntil))
    ) {
      return 'incomplete'
    }
    if (origin && worker > origin.earliestEnd) {
      origin.earliestEnd = worker
      childStarts.set(origin.dispatchId, worker)
      changed = true
    }
    if (row.followUpOf) {
      followed.add(row.followUpOf)
    }
    earliestStart = worker
    const prior = {
      ...row,
      previousOwner: owner,
      creatorFrom,
      creatorUntil,
      possibleFailures,
      earliestEnd: Math.max(
        creatorFrom,
        row.endMs,
        clock?.revoked ?? 0,
        childStarts.get(row.dispatchId) ?? 0
      )
    }
    latest.set(row.taskId, prior)
    earlier.set(row.dispatchId, prior)
  }
  return changed ? 'changed' : 'stable'
}

export function projectTraceLinks(
  trace: z.infer<typeof RunTrace>,
  clocks?: readonly RunTraceClock[]
) {
  trace.remote ||= trace.remoteHeld === true
  if (!trace.incomplete && !trace.active && !trace.removed && !trace.remoteHeld) {
    // A later child can raise the earliest settlement already used by a terminal transfer.
    const childStarts = new Map<string, number>()
    for (let pass = 0; pass <= trace.attempts.length; pass++) {
      const result = checkLinks(trace.attempts, childStarts, clocks)
      if (result === 'stable') {
        return trace
      }
      if (result === 'incomplete') {
        break
      }
    }
  }
  trace.incomplete = true
  for (const row of trace.attempts) {
    row.creator = row.retryOf = row.followUpOf = null
  }
  return trace
}
