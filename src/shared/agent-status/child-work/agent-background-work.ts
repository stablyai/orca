import {
  runsOrcaOrchestrationWait,
  runsOrcaOrchestrationWorkerStart
} from '../../cli/orca-cli-invocations'
import type { AgentChildWorkRecord } from './agent-status-child-work'
import { isLiveChildWork } from './agent-status-child-work-liveness'

/** `newestStart` is when the newest blocking work was first seen; Infinity for a restarted run, whose own start isn't kept. */
export type LiveBackgroundWorkSummary = { count: number; blocking: boolean; newestStart?: number }
export type LiveBackgroundWorkListener = (id: string, summary: LiveBackgroundWorkSummary) => void
export const EMPTY_LIVE_BACKGROUND_WORK: LiveBackgroundWorkSummary = { count: 0, blocking: false }

export function summarizeLiveBackgroundWork(
  records: readonly AgentChildWorkRecord[] | undefined
): LiveBackgroundWorkSummary {
  let count = 0
  let newestStart: number | undefined
  for (const r of records ?? []) {
    if (
      r.provider !== 'claude' ||
      r.membership !== 'live' ||
      !isLiveChildWork(r) ||
      r.residency !== 'background' ||
      r.parentChildWorkId !== undefined ||
      r.kind === 'monitor'
    ) {
      continue
    }
    const start = r.previousInvocations?.length ? Infinity : r.firstObservedAt
    if (r.kind === 'workflow') {
      newestStart = Math.max(newestStart ?? 0, start)
      continue
    }
    if (
      r.kind !== 'agent' &&
      (runsOrcaOrchestrationWorkerStart(r.operation?.input) ||
        runsOrcaOrchestrationWorkerStart(r.description))
    ) {
      continue
    }
    newestStart = Math.max(newestStart ?? 0, start)
    if (
      r.kind === 'agent' ||
      (!runsOrcaOrchestrationWait(r.operation?.input) && !runsOrcaOrchestrationWait(r.description))
    ) {
      count += 1
    }
  }
  return { count, blocking: newestStart !== undefined, newestStart }
}

/** Whether work that may have started since `startedAt` is still live; an unknown time on either side counts. */
export function hasBackgroundWorkSince(
  work: LiveBackgroundWorkSummary | undefined,
  startedAt = 0
): boolean {
  return work?.blocking === true && (work.newestStart ?? Infinity) >= startedAt
}

/** Edge-triggered per-chat live background-work signal; wakes listeners only when count or the newest blocking work changes. */
export class LiveBackgroundWorkSignal {
  private readonly state = new Map<string, LiveBackgroundWorkSummary>()
  private readonly listeners = new Set<{ id?: string; fn: LiveBackgroundWorkListener }>()

  constructor(
    private readonly readRecords: (id: string) => readonly AgentChildWorkRecord[] | undefined,
    private readonly onError?: (id: string, error: unknown) => void
  ) {}

  read = (id: string): LiveBackgroundWorkSummary =>
    summarizeLiveBackgroundWork(this.readRecords(id))

  subscribe = (fn: LiveBackgroundWorkListener, id?: string): (() => void) => {
    const entry = { fn, id }
    this.listeners.add(entry)
    return () => void this.listeners.delete(entry)
  }

  sync = (id: string): void => {
    const next = this.read(id)
    const prev = this.state.get(id) ?? EMPTY_LIVE_BACKGROUND_WORK
    if (next.count === 0 && !next.blocking) {
      this.state.delete(id)
    } else {
      this.state.set(id, next)
    }
    if (prev.count === next.count && prev.newestStart === next.newestStart) {
      return
    }
    for (const { id: target, fn } of Array.from(this.listeners)) {
      if (target === undefined || target === id) {
        try {
          fn(id, next)
        } catch (error) {
          this.onError?.(id, error)
        }
      }
    }
  }
}
