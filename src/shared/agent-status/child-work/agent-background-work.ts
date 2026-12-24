import {
  runsOrcaOrchestrationWait,
  runsOrcaOrchestrationWorkerStart
} from '../../cli/orca-cli-invocations'
import type { AgentJournalCursor } from '../../agent-session/journal/agent-session-journal-identity'
import type { AgentChildWorkRecord } from './agent-status-child-work'
import { isLiveChildWork } from './agent-status-child-work-liveness'

/** `newestStart` is the journal position the newest blocking work was first seen at; absent when any is unknown, as for a restarted run or a start not saved yet. */
export type LiveBackgroundWorkSummary = BackgroundTaskAnswers & {
  count: number
  blocking: boolean
  newestStart?: AgentJournalCursor
}
type FirstSeen = ReadonlyMap<string, AgentJournalCursor>
export type LiveBackgroundWorkListener = (id: string, summary: LiveBackgroundWorkSummary) => void
export const EMPTY_LIVE_BACKGROUND_WORK: LiveBackgroundWorkSummary = { count: 0, blocking: false }

export function summarizeLiveBackgroundWork(
  records: readonly AgentChildWorkRecord[] | undefined,
  firstSeen?: FirstSeen,
  answers?: BackgroundTaskAnswers
): LiveBackgroundWorkSummary {
  let count = 0
  let blocking = false
  let newestStart: AgentJournalCursor | undefined
  const block = (r: AgentChildWorkRecord): void => {
    const start =
      r.startUnsaved || r.previousInvocations?.length ? undefined : firstSeen?.get(r.childWorkId)
    if (!blocking || !start || newestStart?.epoch !== start.epoch) {
      newestStart = blocking ? undefined : start
    } else if (start.sequence > newestStart.sequence) {
      newestStart = start
    }
    blocking = true
  }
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
      block(r)
      continue
    }
    if (
      r.kind !== 'agent' &&
      (runsOrcaOrchestrationWorkerStart(r.operation?.input) ||
        runsOrcaOrchestrationWorkerStart(r.description))
    ) {
      continue
    }
    block(r)
    if (
      r.kind === 'agent' ||
      (!runsOrcaOrchestrationWait(r.operation?.input) && !runsOrcaOrchestrationWait(r.description))
    ) {
      count += 1
    }
  }
  return { count, blocking, newestStart, ...answers }
}

/** Whether work that may have started since `opened` is still live; an unknown position on either side counts. */
export function hasBackgroundWorkSince(
  work: LiveBackgroundWorkSummary | undefined,
  opened: AgentJournalCursor | undefined
): boolean {
  const start = work?.newestStart
  return (
    work?.blocking === true &&
    (!start || !opened || start.epoch !== opened.epoch || start.sequence >= opened.sequence)
  )
}

/** Launch turns awaiting an answer, interrupted, or answered without a unique recipient. */
export type BackgroundTaskAnswers = {
  owedTo?: ReadonlySet<string>
  interruptedFor?: ReadonlySet<string>
  unattributedFor?: ReadonlySet<string>
}

/** Recheck a run on changes to live tasks or the replies still pending for them. */
export class LiveBackgroundWorkSignal {
  private readonly state = new Map<string, LiveBackgroundWorkSummary>()
  private readonly firstSeen = new Map<string, FirstSeen>()
  private readonly listeners = new Set<{ id?: string; fn: LiveBackgroundWorkListener }>()

  constructor(
    private readonly readRecords: (id: string) => readonly AgentChildWorkRecord[] | undefined,
    private readonly journalHead: (id: string) => AgentJournalCursor | undefined,
    private readonly onError?: (id: string, error: unknown) => void,
    readonly taskAnswers?: (id: string) => BackgroundTaskAnswers | undefined
  ) {}

  read = (id: string): LiveBackgroundWorkSummary =>
    summarizeLiveBackgroundWork(
      this.readRecords(id),
      this.firstSeen.get(id),
      this.taskAnswers?.(id)
    )

  subscribe = (fn: LiveBackgroundWorkListener, id?: string): (() => void) => {
    const entry = { fn, id }
    this.listeners.add(entry)
    return () => void this.listeners.delete(entry)
  }

  /** Runs after the evidence's journal rows land, so new work follows the turn that started it; restated work may not (`startUnsaved`). */
  private place(id: string, records: readonly AgentChildWorkRecord[]): FirstSeen {
    const prev = this.firstSeen.get(id)
    const placed = new Map<string, AgentJournalCursor>()
    for (const { childWorkId } of records) {
      const at = prev?.get(childWorkId) ?? this.journalHead(id)
      if (at) {
        placed.set(childWorkId, at)
      }
    }
    if (placed.size > 0) {
      this.firstSeen.set(id, placed)
    } else {
      this.firstSeen.delete(id)
    }
    return placed
  }

  sync = (id: string): void => {
    const records = this.readRecords(id) ?? []
    const answers = this.taskAnswers?.(id)
    const next = summarizeLiveBackgroundWork(records, this.place(id, records), answers)
    const prev = this.state.get(id) ?? EMPTY_LIVE_BACKGROUND_WORK
    if (next.count === 0 && !next.blocking && !answers) {
      this.state.delete(id)
    } else {
      this.state.set(id, next)
    }
    if (
      prev.count === next.count &&
      prev.blocking === next.blocking &&
      prev.newestStart === next.newestStart &&
      prev.owedTo === next.owedTo &&
      prev.interruptedFor === next.interruptedFor &&
      prev.unattributedFor === next.unattributedFor
    ) {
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
