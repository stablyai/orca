import {
  runsOrcaOrchestrationWait,
  runsOrcaOrchestrationWorkerStart
} from '../../cli/orca-cli-invocations'
import type { AgentJournalCursor } from '../../agent-session/journal/agent-session-journal-identity'
import type { AgentChildWorkRecord } from './agent-status-child-work'
import { isAgentChildWorkKind, isLiveChildWork } from './agent-status-child-work-liveness'
import type { AgentChildWorkView } from './agent-status-child-work-view'

/** `launch` is the tool call that started the work, when known. `start` is the journal position it was first seen at; absent when unknown, as for a restarted run or a start not saved yet. */
type BlockingWork = {
  launch: string
  start?: AgentJournalCursor
  seenAt: number
  awaitsMail: boolean
}
export type LiveBackgroundWorkSummary = BackgroundTaskAnswers & {
  count: number
  blocking: boolean
  blockers: readonly BlockingWork[]
}
type FirstSeen = ReadonlyMap<string, AgentJournalCursor>
export type LiveBackgroundWorkListener = (id: string, summary: LiveBackgroundWorkSummary) => void
const EMPTY_LIVE_BACKGROUND_WORK: LiveBackgroundWorkSummary = {
  count: 0,
  blocking: false,
  blockers: []
}

export function summarizeLiveBackgroundWork(
  records: readonly AgentChildWorkRecord[] | undefined,
  firstSeen?: FirstSeen,
  answers?: BackgroundTaskAnswers
): LiveBackgroundWorkSummary {
  let count = 0
  const blockers: BlockingWork[] = []
  const block = (r: AgentChildWorkRecord, awaitsMail = false): void => {
    const start =
      r.startUnsaved || r.previousInvocations?.length ? undefined : firstSeen?.get(r.childWorkId)
    blockers.push({
      launch: r.invocation.invocationId,
      start,
      seenAt: r.firstObservedAt,
      awaitsMail
    })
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
    const awaitsMail =
      r.kind !== 'agent' &&
      (runsOrcaOrchestrationWait(r.operation?.input) || runsOrcaOrchestrationWait(r.description))
    block(r, awaitsMail)
    if (!awaitsMail) {
      count += 1
    }
  }
  return { count, blocking: blockers.length > 0, blockers, ...answers }
}

/** Whether work that may have started since `opened` is still live; an unknown position on either side counts, a launch in `except` never does. */
export function hasBackgroundWorkSince(
  work: LiveBackgroundWorkSummary | undefined,
  opened: AgentJournalCursor | undefined,
  except?: ReadonlySet<string>
): boolean {
  return (
    work?.blockers.some(
      ({ launch, start }) =>
        !except?.has(launch) &&
        (!start || !opened || start.epoch !== opened.epoch || start.sequence >= opened.sequence)
    ) === true
  )
}

/** Work that runs longer than this is taken for a server or a hang, which brings no answer. */
const BACKGROUND_ANSWER_MS = 30 * 60_000

/** How much longer this work may wake its agent with something to answer: 0 for none, `Infinity`
 *  for ended work the agent has not reacted to yet, whose own expiry ends that. */
export function backgroundAnswerWaitMs(work: LiveBackgroundWorkSummary, now: number): number {
  // A clock set back must not make work look younger than new.
  const waits = work.blockers.map(({ seenAt, awaitsMail }) =>
    awaitsMail ? 0 : BACKGROUND_ANSWER_MS - Math.max(0, now - seenAt)
  )
  return work.owedTo ? Infinity : Math.max(0, ...waits)
}

/** The same wait for an agent that starts its own turn once a subagent ends but never reports that
 *  turn as owed: a subagent that ended since its last turn counts for `wakeMs` more. */
export function subagentAnswerWaitMs(
  children: readonly AgentChildWorkView[],
  turnEndedAt: number | undefined,
  wakeMs: number,
  now: number
): number {
  const waits = children.map(({ kind, state, firstObservedAt, settledAt }) => {
    if (!isAgentChildWorkKind(kind)) {
      return 0
    }
    if (isLiveChildWork({ kind, state })) {
      return BACKGROUND_ANSWER_MS - Math.max(0, now - firstObservedAt)
    }
    const wakeDue = settledAt !== undefined && settledAt > (turnEndedAt ?? -Infinity)
    return wakeDue ? wakeMs - Math.max(0, now - settledAt) : 0
  })
  return Math.max(0, ...waits)
}

function sameBlockers(a: readonly BlockingWork[], b: readonly BlockingWork[]): boolean {
  return (
    a.length === b.length &&
    a.every(({ launch, start }, i) => launch === b[i]?.launch && start === b[i]?.start)
  )
}

/** Work awaiting an answer, or whose agent ended before giving it: its launch turn's item id, a newline, then the call that started it when known. */
export type BackgroundTaskAnswers = {
  owedTo?: ReadonlySet<string>
  interruptedFor?: ReadonlySet<string>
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
      sameBlockers(prev.blockers, next.blockers) &&
      prev.owedTo === next.owedTo &&
      prev.interruptedFor === next.interruptedFor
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
