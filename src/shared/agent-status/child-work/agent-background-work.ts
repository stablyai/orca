import {
  runsOrcaOrchestrationWait,
  runsOrcaOrchestrationWorkerStart
} from '../../cli/orca-cli-invocations'
import type { AgentJournalCursor } from '../../agent-session/journal/agent-session-journal-identity'
import { isOpenCodeAgent } from '../../program-status/opencode-program-status'
import type { AgentChildWorkRecord } from './agent-status-child-work'
import { isLiveChildWork } from './agent-status-child-work-liveness'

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
  /** Newest live start and successful finish. Only questions wait for OpenCode subagents. */
  openCodeLiveSince?: number
  openCodeResultAt?: number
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
  answers?: BackgroundTaskAnswers,
  openCodeResultAfterRevision?: number
): LiveBackgroundWorkSummary {
  let count = 0
  let openCodeLiveSince: number | undefined
  let openCodeResultAt: number | undefined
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
    if (r.residency !== 'background' || r.parentChildWorkId !== undefined) {
      continue
    }
    const live = r.membership === 'live' && isLiveChildWork(r)
    if (r.kind === 'agent' && isOpenCodeAgent(r.provider)) {
      if (live) {
        openCodeLiveSince = Math.max(openCodeLiveSince ?? 0, r.firstObservedAt)
      } else if (
        r.outcome === 'succeeded' &&
        r.settledAt !== undefined &&
        (openCodeResultAfterRevision === undefined || r.revision > openCodeResultAfterRevision)
      ) {
        openCodeResultAt = Math.max(openCodeResultAt ?? 0, r.settledAt)
      }
      continue
    }
    if (r.provider !== 'claude' || !live || r.kind === 'monitor') {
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
  return {
    count,
    blocking: blockers.length > 0,
    blockers,
    openCodeLiveSince,
    openCodeResultAt,
    ...answers
  }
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
// Bound a missing OpenCode wake like Claude's wait for a reaction to a task result.
const OPENCODE_WAKE_MS = 10 * 60_000

/** How much longer this work may wake its agent with something to answer: 0 for none, `Infinity`
 *  for ended work the agent has not reacted to yet, whose own expiry ends that. */
export function backgroundAnswerWaitMs(
  work: LiveBackgroundWorkSummary,
  now: number,
  turnEndedAt: number | undefined
): number {
  // A clock set back must not make work look younger than new.
  const waits = work.blockers.map(({ seenAt, awaitsMail }) =>
    awaitsMail ? 0 : BACKGROUND_ANSWER_MS - Math.max(0, now - seenAt)
  )
  if (work.openCodeLiveSince !== undefined) {
    waits.push(BACKGROUND_ANSWER_MS - Math.max(0, now - work.openCodeLiveSince))
  }
  // A later parent turn has already had a chance to answer from this result.
  if (
    work.openCodeResultAt !== undefined &&
    turnEndedAt !== undefined &&
    work.openCodeResultAt > turnEndedAt
  ) {
    waits.push(OPENCODE_WAKE_MS - Math.max(0, now - work.openCodeResultAt))
  }
  return work.owedTo ? Infinity : Math.max(0, ...waits)
}

function sameBlockers(a: readonly BlockingWork[], b: readonly BlockingWork[]): boolean {
  return (
    a.length === b.length &&
    a.every(({ launch, start }, i) => launch === b[i]?.launch && start === b[i]?.start)
  )
}

/** Launch turns awaiting an answer, or whose agent ended before giving it. */
export type BackgroundTaskAnswers = {
  owedTo?: ReadonlySet<string>
  interruptedFor?: ReadonlySet<string>
}

/** Recheck a run on changes to live tasks or the replies still pending for them. */
export class LiveBackgroundWorkSignal {
  private readonly state = new Map<string, LiveBackgroundWorkSummary>()
  private readonly firstSeen = new Map<string, FirstSeen>()
  private readonly endedRevisions = new Map<string, number>()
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
      this.taskAnswers?.(id),
      this.endedRevisions.get(id)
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

  sync = (id: string, sessionEnded = false): void => {
    const records = this.readRecords(id) ?? []
    if (records.length === 0) {
      this.endedRevisions.delete(id)
    } else if (sessionEnded) {
      const maxRevision = records.reduce((max, record) => Math.max(max, record.revision), 0)
      this.endedRevisions.set(id, Math.max(this.endedRevisions.get(id) ?? 0, maxRevision))
    }
    const answers = this.taskAnswers?.(id)
    const next = summarizeLiveBackgroundWork(
      records,
      this.place(id, records),
      answers,
      this.endedRevisions.get(id)
    )
    const prev = this.state.get(id) ?? EMPTY_LIVE_BACKGROUND_WORK
    if (
      next.count === 0 &&
      !next.blocking &&
      !answers &&
      next.openCodeLiveSince === undefined &&
      next.openCodeResultAt === undefined
    ) {
      this.state.delete(id)
    } else {
      this.state.set(id, next)
    }
    if (
      prev.count === next.count &&
      prev.openCodeLiveSince === next.openCodeLiveSince &&
      prev.openCodeResultAt === next.openCodeResultAt &&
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
