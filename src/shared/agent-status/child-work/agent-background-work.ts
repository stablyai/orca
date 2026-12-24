import {
  runsOrcaOrchestrationWait,
  runsOrcaOrchestrationWorkerStart
} from '../../cli/orca-cli-invocations'
import type { AgentChildWorkRecord } from './agent-status-child-work'
import { isLiveChildWork } from './agent-status-child-work-liveness'

export type LiveBackgroundWorkSummary = { count: number; blocking: boolean }
export type LiveBackgroundWorkListener = (id: string, summary: LiveBackgroundWorkSummary) => void

type LiveBackgroundWork = { count: number; blockingOrigins: Set<string | undefined> }

function collectLiveBackgroundWork(
  records: readonly AgentChildWorkRecord[] | undefined
): LiveBackgroundWork {
  let count = 0
  const blockingOrigins = new Set<string | undefined>()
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
    if (r.kind === 'workflow') {
      blockingOrigins.add(r.originTurnItemId)
      continue
    }
    if (
      r.kind !== 'agent' &&
      (runsOrcaOrchestrationWorkerStart(r.operation?.input) ||
        runsOrcaOrchestrationWorkerStart(r.description))
    ) {
      continue
    }
    blockingOrigins.add(r.originTurnItemId)
    if (
      r.kind === 'agent' ||
      (!runsOrcaOrchestrationWait(r.operation?.input) && !runsOrcaOrchestrationWait(r.description))
    ) {
      count += 1
    }
  }
  return { count, blockingOrigins }
}

/** With turns, only work they started, or whose turn is unknown, is `blocking`. */
export function summarizeLiveBackgroundWork(
  records: readonly AgentChildWorkRecord[] | undefined,
  originTurnItemIds?: readonly string[]
): LiveBackgroundWorkSummary {
  const { count, blockingOrigins } = collectLiveBackgroundWork(records)
  const blocking =
    originTurnItemIds === undefined
      ? blockingOrigins.size > 0
      : [undefined, ...originTurnItemIds].some((origin) => blockingOrigins.has(origin))
  return { count, blocking }
}

/** Edge-triggered per-chat live background-work signal; wakes listeners only when count or the turns with blocking work change. */
export class LiveBackgroundWorkSignal {
  private readonly state = new Map<string, LiveBackgroundWork>()
  private readonly listeners = new Set<{ id?: string; fn: LiveBackgroundWorkListener }>()

  constructor(
    private readonly readRecords: (id: string) => readonly AgentChildWorkRecord[] | undefined,
    private readonly onError?: (id: string, error: unknown) => void
  ) {}

  read = (id: string, originTurnItemIds?: readonly string[]): LiveBackgroundWorkSummary =>
    summarizeLiveBackgroundWork(this.readRecords(id), originTurnItemIds)

  subscribe = (fn: LiveBackgroundWorkListener, id?: string): (() => void) => {
    const entry = { fn, id }
    this.listeners.add(entry)
    return () => void this.listeners.delete(entry)
  }

  sync = (id: string): void => {
    const next = collectLiveBackgroundWork(this.readRecords(id))
    const prev = this.state.get(id)
    if (next.count === 0 && next.blockingOrigins.size === 0) {
      this.state.delete(id)
    } else {
      this.state.set(id, next)
    }
    const prevOrigins = prev?.blockingOrigins ?? new Set()
    if (
      (prev?.count ?? 0) === next.count &&
      prevOrigins.size === next.blockingOrigins.size &&
      [...next.blockingOrigins].every((origin) => prevOrigins.has(origin))
    ) {
      return
    }
    const summary = { count: next.count, blocking: next.blockingOrigins.size > 0 }
    for (const { id: target, fn } of Array.from(this.listeners)) {
      if (target === undefined || target === id) {
        try {
          fn(id, summary)
        } catch (error) {
          this.onError?.(id, error)
        }
      }
    }
  }
}
