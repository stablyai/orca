// An unattended worker's ordered fallback agents: when it may move to the next one.
import {
  fallbackAgentsOfEntries,
  isCurrentFallbackEntry,
  needsFallbackEntries,
  normalizeFallbackEntryList,
  readFallbackEntries,
  type FallbackAgentEntry
} from '../../bots/fallback/fallback-agent-entries'
import {
  parseFallbackEntrySpec,
  splitFallbackEntryWords
} from '../../bots/fallback/fallback-agent-entry-spec'
import {
  agentFallbackFailureTrigger,
  type AgentFallbackFailureTrigger
} from '../../agent-session/failures/agent-fallback-failure-trigger'

export const WORKER_FALLBACK_AGENTS_MAX = 8

const AGENT_WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export type WorkerFallbackEntry = FallbackAgentEntry<string>

/** `--fallback-agent a,b` (or repeated) as entries of agent[:model[@effort]]; `none` or an empty
 *  value clears it. `invalid` names the first word whose agent cannot be an agent id. */
export function parseWorkerFallbackAgents(
  values: readonly string[]
): { entries: WorkerFallbackEntry[] } | { invalid: string } | { error: string } {
  const words = values.flatMap(splitFallbackEntryWords)
  if (words.length === 1 && (words[0] === 'none' || words[0] === 'off')) {
    return { entries: [] }
  }
  const entries: WorkerFallbackEntry[] = []
  for (const word of words) {
    const agent = word.split(':', 1)[0]!
    if (!AGENT_WORD.test(agent)) {
      return { invalid: word }
    }
    const entry = parseFallbackEntrySpec(word, [agent])
    if ('error' in entry) {
      return { error: entry.error }
    }
    entries.push(entry)
  }
  return { entries }
}

/** The list a new worker starts with, before its start agent is dropped. `requested` is the flag's list
 *  (`[]` for `none`), undefined when no flag was given. Only a flagless start takes the shared list, and
 *  never one Orca made to move a worker on, which carries its remaining agents explicitly. */
export function resolveWorkerFallbackAgents<T>(args: {
  requested: readonly T[] | undefined
  shared: readonly T[]
  /** Started by Orca moving a worker to its next agent. */
  movedByFallback: boolean
  modelPinned: boolean
  reusedTerminal: boolean
  onServer: boolean
}): readonly T[] {
  if (args.movedByFallback) {
    return args.requested ?? []
  }
  if (args.requested !== undefined) {
    return args.requested
  }
  // These starts never move, so the shared list would only be noise in their start options.
  return args.modelPinned || args.reusedTerminal || args.onServer ? [] : args.shared
}

/** The list as recorded: entries the worker already runs (its agent on its model, or that agent with no
 *  model) and repeats dropped, first mention kept. */
export function normalizeWorkerFallbackEntries(
  current: { agent: string | undefined; model?: string | undefined },
  list: readonly WorkerFallbackEntry[] | undefined
): WorkerFallbackEntry[] {
  const runsOn = current.agent === undefined ? undefined : { ...current, agent: current.agent }
  return normalizeFallbackEntryList(list, null, WORKER_FALLBACK_AGENTS_MAX).filter(
    (entry) => runsOn === undefined || !isCurrentFallbackEntry(entry, runsOn)
  )
}

/** The recorded entries: agent names (an older host's) and, beside them, the entries with models. */
export function readWorkerFallbackEntries(
  agents: unknown,
  entries: unknown
): WorkerFallbackEntry[] {
  return readFallbackEntries(agents, entries, null, WORKER_FALLBACK_AGENTS_MAX)
}

/** The start-option fields for `entries`: agent names an older host reads, models only when needed. */
export function workerFallbackFields(entries: readonly WorkerFallbackEntry[]): {
  fallbackAgents?: string[]
  fallbackEntries?: WorkerFallbackEntry[]
} {
  return {
    ...(entries.length ? { fallbackAgents: fallbackAgentsOfEntries(entries) } : {}),
    ...(needsFallbackEntries(entries) ? { fallbackEntries: [...entries] } : {})
  }
}

export type WorkerFallbackTrigger = AgentFallbackFailureTrigger | 'hung'

/** What a stop shows of why the worker cannot go on, in the fields every report already carries. */
export type WorkerStopFacts = {
  reason: string
  requestError?: { kind?: string | undefined } | undefined
  blockedStart?: { signIn?: true | undefined } | undefined
  /** The turn made no progress, with no tool running, past the model-wait limit. */
  hung?: true | undefined
  /** For `exited`: the worker was working when its agent ended. */
  midTurn?: true | undefined
  /** For `exited`: an idle chat that mail starts again, which lost no turn. */
  restartsOnMail?: true | undefined
  /** For `never-ready`: no screen only a person answers was up, so the agent itself never got ready. */
  agentUnresponsive?: true | undefined
  /** For `start-failed`: the typed failure that kept the agent from starting. */
  startFailureKind?: string | undefined
}

/** Only a typed failure of the agent itself qualifies: a usage limit, a sign-in wait, a start that
 *  never got going, an agent that ended mid-turn or went silent, or a busy or unreachable provider. An
 *  ordinary error, a failed build, a refusal, a finished turn or a review comment never does. */
export function workerFallbackTrigger(stop: WorkerStopFacts): WorkerFallbackTrigger | null {
  if (stop.reason === 'start-blocked') {
    return stop.blockedStart?.signIn === true ? 'sign-in' : null
  }
  if (stop.hung) {
    return 'hung'
  }
  if (stop.reason === 'never-ready') {
    return stop.agentUnresponsive ? 'start-failed' : null
  }
  if (stop.reason === 'start-failed') {
    return stop.startFailureKind === 'modelUnavailable'
      ? 'start-failed'
      : agentFallbackFailureTrigger(stop.startFailureKind)
  }
  if (stop.reason === 'exited' && !stop.requestError) {
    return stop.midTurn && !stop.restartsOnMail ? 'crashed' : null
  }
  return agentFallbackFailureTrigger(stop.requestError?.kind)
}

/** A stop whose Dispatch already ended on its own: the move starts the next agent without a stop. */
export function workerFallbackAfterEnd(stop: WorkerStopFacts): boolean {
  return stop.reason === 'exited' || stop.reason === 'never-ready' || stop.reason === 'start-failed'
}

export type WorkerFallbackDecision =
  | {
      switch: true
      next: WorkerFallbackEntry
      remaining: WorkerFallbackEntry[]
      trigger: WorkerFallbackTrigger
    }
  | {
      switch: false
      why: 'no-list' | 'no-trigger' | 'model-pinned' | 'reused-terminal' | 'exhausted'
    }

export function decideWorkerAgentFallback(args: {
  /** The agent the worker ran on, and the model when one was named. */
  agent: string | undefined
  model?: string | undefined
  /** The entries recorded after it, in order. */
  fallbackAgents: readonly WorkerFallbackEntry[]
  /** The caller named a model for this run, which belongs to its agent alone; a model a move carried
   *  over from an entry does not count. */
  modelPinned: boolean
  /** The worker was an agent already running in a terminal the caller named. */
  reusedTerminal: boolean
  trigger: WorkerFallbackTrigger | null
}): WorkerFallbackDecision {
  if (args.fallbackAgents.length === 0) {
    return { switch: false, why: 'no-list' }
  }
  if (args.trigger === null) {
    return { switch: false, why: 'no-trigger' }
  }
  if (args.reusedTerminal) {
    return { switch: false, why: 'reused-terminal' }
  }
  if (args.modelPinned) {
    return { switch: false, why: 'model-pinned' }
  }
  const [next, ...remaining] = normalizeWorkerFallbackEntries(args, args.fallbackAgents)
  return next === undefined
    ? { switch: false, why: 'exhausted' }
    : { switch: true, next, remaining, trigger: args.trigger }
}

/** Kept on the Dispatch Orca started on the next agent: where the Task came from and why it moved. */
export type WorkerAgentFallbackRecord = {
  fromDispatchId: string
  fromAgent: string | null
  trigger: WorkerFallbackTrigger
  /** Every agent the Task has run on so far, as agent[:model[@effort]], this Dispatch's last. */
  ran: string[]
}
