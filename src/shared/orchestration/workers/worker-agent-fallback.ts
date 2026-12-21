// An unattended worker's ordered fallback agents: when it may move to the next one.

export const WORKER_FALLBACK_AGENTS_MAX = 8

const AGENT_WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** `--fallback-agent a,b` (or repeated) as a list; `none` or an empty value clears it. `invalid` names
 *  the first word that cannot be an agent id. */
export function parseWorkerFallbackAgents(
  values: readonly string[]
): { agents: string[] } | { invalid: string } {
  const words = values
    .flatMap((value) => value.split(/[\s,]+/))
    .map((word) => word.trim())
    .filter((word) => word.length > 0)
  if (words.length === 1 && (words[0] === 'none' || words[0] === 'off')) {
    return { agents: [] }
  }
  const invalid = words.find((word) => !AGENT_WORD.test(word))
  return invalid === undefined ? { agents: words } : { invalid }
}

/** The list a new worker starts with, before its start agent is dropped. `requested` is the flag's list
 *  (`[]` for `none`), undefined when no flag was given. Only a flagless start takes the shared list, and
 *  never one Orca made to move a worker on, which carries its remaining agents explicitly. */
export function resolveWorkerFallbackAgents(args: {
  requested: readonly string[] | undefined
  shared: readonly string[]
  /** Started by Orca moving a worker to its next agent. */
  movedByFallback: boolean
  modelPinned: boolean
  reusedTerminal: boolean
  onServer: boolean
}): readonly string[] {
  if (args.movedByFallback) {
    return args.requested ?? []
  }
  if (args.requested !== undefined) {
    return args.requested
  }
  // These starts never move, so the shared list would only be noise in their start options.
  return args.modelPinned || args.reusedTerminal || args.onServer ? [] : args.shared
}

/** The list as recorded: the agent the worker starts on and repeats dropped, first mention kept. */
export function normalizeWorkerFallbackAgents(
  agent: string | undefined,
  list: readonly string[] | undefined
): string[] {
  const seen = new Set<string>(agent === undefined ? [] : [agent])
  const kept: string[] = []
  for (const entry of list ?? []) {
    if (!seen.has(entry)) {
      seen.add(entry)
      kept.push(entry)
    }
  }
  return kept
}

export type WorkerFallbackTrigger = 'usage-limit' | 'sign-in'

/** What a stop shows of why the worker cannot go on, in the fields every report already carries. */
export type WorkerStopFacts = {
  reason: string
  requestError?: { kind?: string | undefined } | undefined
  blockedStart?: { signIn?: true | undefined } | undefined
}

/** Only a typed usage, quota or rate limit failure, a start parked on a sign-in screen, or a chat agent
 *  that says it is signed out qualifies: an ordinary error, a failed build or a review comment never does. */
export function workerFallbackTrigger(stop: WorkerStopFacts): WorkerFallbackTrigger | null {
  if (stop.reason === 'start-blocked') {
    return stop.blockedStart?.signIn === true ? 'sign-in' : null
  }
  const kind = stop.requestError?.kind
  return kind === 'usageLimitReached' ? 'usage-limit' : kind === 'notSignedIn' ? 'sign-in' : null
}

export type WorkerFallbackDecision =
  | { switch: true; next: string; remaining: string[]; trigger: WorkerFallbackTrigger }
  | {
      switch: false
      why: 'no-list' | 'no-trigger' | 'model-pinned' | 'reused-terminal' | 'exhausted'
    }

export function decideWorkerAgentFallback(args: {
  /** The agent the worker ran on. */
  agent: string | undefined
  /** The agents recorded after it, in order. */
  fallbackAgents: readonly string[]
  /** The caller named a model for this run, which belongs to its agent alone. */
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
  const [next, ...remaining] = normalizeWorkerFallbackAgents(args.agent, args.fallbackAgents)
  return next === undefined
    ? { switch: false, why: 'exhausted' }
    : { switch: true, next, remaining, trigger: args.trigger }
}

/** Kept on the Dispatch Orca started on the next agent: where the Task came from and why it moved. */
export type WorkerAgentFallbackRecord = {
  fromDispatchId: string
  fromAgent: string | null
  trigger: WorkerFallbackTrigger
  /** Every agent the Task has run on so far, this Dispatch's last. */
  ran: string[]
}
