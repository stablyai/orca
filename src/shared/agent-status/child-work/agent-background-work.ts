import {
  runsOrcaOrchestrationWait,
  runsOrcaOrchestrationWorkerStart
} from '../../cli/orca-cli-invocations'
import type { AgentChildWorkRecord } from './agent-status-child-work'
import { isLiveChildWork } from './agent-status-child-work-liveness'

export type LiveBackgroundWorkSummary = { count: number; blocking: boolean }
export type LiveBackgroundWorkListener = (id: string, summary: LiveBackgroundWorkSummary) => void
export const EMPTY_LIVE_BACKGROUND_WORK: LiveBackgroundWorkSummary = { count: 0, blocking: false }

/** Agents checked to start a later turn when background work they started finishes after the turn ends. */
const BACKGROUND_COMPLETION_STARTS_TURN: ReadonlySet<string> = new Set([
  'claude',
  'antigravity',
  'qwen-code',
  'codebuddy',
  'grok'
])

export function agentBackgroundCompletionStartsTurn(provider: string): boolean {
  return BACKGROUND_COMPLETION_STARTS_TURN.has(provider)
}

export function summarizeLiveBackgroundWork(
  records: readonly AgentChildWorkRecord[] | undefined
): LiveBackgroundWorkSummary {
  let count = 0
  let blocking = false
  for (const r of records ?? []) {
    if (
      !agentBackgroundCompletionStartsTurn(r.provider) ||
      r.membership !== 'live' ||
      !isLiveChildWork(r) ||
      r.residency !== 'background' ||
      r.parentChildWorkId !== undefined ||
      r.kind === 'monitor'
    ) {
      continue
    }
    if (r.kind === 'workflow') {
      blocking = true
      continue
    }
    if (
      r.kind !== 'agent' &&
      (runsOrcaOrchestrationWorkerStart(r.operation?.input) ||
        runsOrcaOrchestrationWorkerStart(r.description))
    ) {
      continue
    }
    blocking = true
    if (
      r.provider === 'claude' &&
      (r.kind === 'agent' ||
        (!runsOrcaOrchestrationWait(r.operation?.input) &&
          !runsOrcaOrchestrationWait(r.description)))
    ) {
      count += 1
    }
  }
  return { count, blocking }
}

/** Edge-triggered per-chat live background-work signal; wakes listeners only when count or blocking changes. */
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
    if (prev.count === next.count && prev.blocking === next.blocking) {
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
