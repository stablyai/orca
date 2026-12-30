/** Kept open, or temporary with the host's deadline (null while it runs or works again); the host
 *  answers null when nothing closes it. Hosts without orchestration.worker-keep-open.v1 lack the method. */
export type WorkerAutoCloseState =
  | { kept: true }
  | { kept: false; closesAt: string | null; boundTo?: BoundWorker }

/** On a terminal that closes with a worker: that worker, by its pane and the name its record has.
 *  Older hosts omit it. */
export type BoundWorker = {
  paneKey: string
  worktreeId: string | null
  name: string | null
  /** The agent the worker started with, for its icon once its tab is gone. */
  agent: string | null
}

export function readWorkerAutoCloseReply(result: unknown): WorkerAutoCloseState | null {
  if (typeof result !== 'object' || result === null || !('autoClose' in result)) {
    return null
  }
  const state = result.autoClose
  if (typeof state !== 'object' || state === null || !('kept' in state)) {
    return null
  }
  if (state.kept === true) {
    return { kept: true }
  }
  const closesAt = 'closesAt' in state ? state.closesAt : null
  const boundTo = 'boundTo' in state ? readBoundWorker(state.boundTo) : null
  return {
    kept: false,
    closesAt: typeof closesAt === 'string' ? closesAt : null,
    ...(boundTo ? { boundTo } : {})
  }
}

function readBoundWorker(value: unknown): BoundWorker | null {
  if (typeof value !== 'object' || value === null || !('paneKey' in value)) {
    return null
  }
  const { paneKey } = value
  const worktreeId = 'worktreeId' in value ? value.worktreeId : null
  const name = 'name' in value ? value.name : null
  const agent = 'agent' in value ? value.agent : null
  return typeof paneKey === 'string'
    ? {
        paneKey,
        worktreeId: typeof worktreeId === 'string' ? worktreeId : null,
        name: typeof name === 'string' ? name : null,
        agent: typeof agent === 'string' ? agent : null
      }
    : null
}

/** How long after a temporary worker finishes its host closes it; the banner's copy and progress follow it. */
export const WORKER_AUTO_CLOSE_GRACE_MS = 2 * 60_000

/** m:ss until the host's deadline, never below 0:00. */
export function formatWorkerAutoCloseCountdown(closesAt: string, nowMs: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(closesAt) - nowMs) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

// A temporary worker is re-read to follow its finish and follow-ups; its countdown ticks locally. Kept,
// unanswered and not-yet-temporary states are re-read rarely, so another client's change or a turned-on setting shows.
const TEMPORARY_POLL_MS = 15_000
const SETTLED_POLL_MS = 60_000

export function workerAutoClosePollIntervalMs(state: WorkerAutoCloseState | null): number {
  return state && !state.kept ? TEMPORARY_POLL_MS : SETTLED_POLL_MS
}

/** Reads now and again until the returned stop is called; a rejected read is a null state with no answer. */
export function pollWorkerAutoClose(
  read: () => Promise<WorkerAutoCloseState | null>,
  onState: (state: WorkerAutoCloseState | null, answered: boolean) => void,
  initialDelayMs = 0
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const poll = (): void => {
    const settle = (state: WorkerAutoCloseState | null, answered: boolean): void => {
      if (!stopped) {
        onState(state, answered)
        timer = setTimeout(poll, workerAutoClosePollIntervalMs(state))
      }
    }
    void read().then(
      (state) => settle(state, true),
      () => settle(null, false)
    )
  }
  if (initialDelayMs > 0) {
    timer = setTimeout(poll, initialDelayMs)
  } else {
    poll()
  }
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

// One state per worker for every surface showing it, so a reply from the tab menu reaches the strip.
// `answered` is the host's own last state; `state` can run ahead of it while a change is on its way.
const published = new Map<
  string,
  { state: WorkerAutoCloseState | null; worker?: boolean; answered: WorkerAutoCloseState | null }
>()
const listeners = new Map<string, Set<() => void>>()

/** Without `worker` (an older host, or a change of state only) the last answer stands. */
export function publishWorkerAutoClose(
  key: string,
  state: WorkerAutoCloseState | null,
  worker = published.get(key)?.worker
): void {
  setPublished(key, { state, worker, answered: state })
}

/** Shows a state the host hasn't answered with: a change on its way, or null after a failed poll. */
export function publishExpectedWorkerAutoClose(
  key: string,
  state: WorkerAutoCloseState | null
): void {
  const current = published.get(key)
  setPublished(key, { state, worker: current?.worker, answered: current?.answered ?? null })
}

function setPublished(
  key: string,
  entry: {
    state: WorkerAutoCloseState | null
    worker?: boolean
    answered: WorkerAutoCloseState | null
  }
): void {
  const subscribed = listeners.get(key)
  if (subscribed) {
    published.set(key, entry)
    subscribed.forEach((listener) => listener())
  }
}

/** Publishes what the host keeps after a change; false when neither its reply nor a new read confirms it. */
export async function settleWorkerKeepOpen(args: {
  key: string
  keep: boolean
  write: () => Promise<WorkerAutoCloseState | null>
  /** Rejects when the host can't be asked; null is its answer for a pane that won't close by itself. */
  read: () => Promise<WorkerAutoCloseState | null>
}): Promise<boolean> {
  const { key, keep, write, read } = args
  const answeredBefore = published.get(key)?.answered
  try {
    publishWorkerAutoClose(key, await write())
    return true
  } catch {
    try {
      const state = await read()
      publishWorkerAutoClose(key, state)
      return state === null || state.kept === keep
    } catch {
      // An overlapping change or poll may have had an answer meanwhile.
      const answered = published.get(key)?.answered
      publishExpectedWorkerAutoClose(key, answered ?? null)
      return answered !== answeredBefore && answered?.kept === keep
    }
  }
}

export function readPublishedWorkerAutoClose(key: string | null): WorkerAutoCloseState | null {
  return key === null ? null : (published.get(key)?.state ?? null)
}

/** Older hosts show a worker only by its auto-close state; a terminal bound to a worker is not one. */
export function readPublishedIsWorker(key: string | null): boolean {
  const { state = null, worker } = (key !== null && published.get(key)) || {}
  return worker ?? (state !== null && (state.kept || !state.boundTo))
}

export function subscribeWorkerAutoClose(key: string | null, listener: () => void): () => void {
  if (key === null) {
    return () => {}
  }
  const subscribed = listeners.get(key) ?? new Set()
  listeners.set(key, subscribed)
  subscribed.add(listener)
  return () => {
    subscribed.delete(listener)
    if (subscribed.size === 0) {
      listeners.delete(key)
      published.delete(key)
    }
  }
}
