// A chat's card edits waiting to save on its host, outside any view: one queue per chat that holds
// edits until a read says the host keeps them (probing on its own once the view has gone), sends
// one write per surface at a time, and retries with backoff while the host can't be reached.
import type {
  AgentSessionReadCardStatesResult,
  AgentSessionWriteCardStateResult
} from '../../rpc-contract/structured-agent-session/agent-session-card-state-params'
import type { OrcaUiJson } from './orca-ui-data-model'
import { orcaUiMergeEdits, type OrcaUiSavedState } from './orca-ui-surface'

/** Card files in the chat's scratch folder on its host; one identity per chat. */
export type OrcaUiCardFiles = {
  /** A file's contents if already read; never starts a read. */
  peekFile: (file: string) => string | undefined
  /** Null when the file can't be read. */
  readFile: (file: string) => Promise<string | null>
}

type CardEdit = {
  surfaceId: string
  /** The reply that made the surface. */
  itemId: string
  /** The reply holding the surface's latest message when the edit was made. */
  atItemId: string
  base: number
  patches: Record<string, OrcaUiJson>
}

export type OrcaUiCardHost = OrcaUiCardFiles & {
  /** Null when the host doesn't keep edits; throws when it can't be reached right now. */
  readStates: (surfaceIds: string[]) => Promise<AgentSessionReadCardStatesResult | null>
  /** Throws when the host can't be reached right now. */
  writeState: (edit: CardEdit) => Promise<AgentSessionWriteCardStateResult>
}

const RETRY_MS = 5000
const RETRY_MAX_MS = 5 * 60_000
/** Unanswered calls in a row before a chat's waiting edits are given up (about 40 minutes). */
const MAX_FAILURES = 12

/** One edit waiting to save: its patches, the revision they were made on, and the card's reply. */
export type Waiting = OrcaUiSavedState & { itemId: string }
export type Backoff = { schedule: (run: () => void) => void; reset: () => void; stop: () => void }

/** One retry timer that waits longer after each failure, while the host stays unreachable. */
export function createBackoff(): Backoff {
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    schedule: (run) => {
      clearTimeout(timer)
      timer = setTimeout(run, Math.min(RETRY_MS * 2 ** failures, RETRY_MAX_MS))
      failures += 1
    },
    reset: () => {
      failures = 0
    },
    stop: () => clearTimeout(timer)
  }
}

/** A later edit merges into an earlier one only on the same revision of the same card. */
export function mergeWaiting(earlier: Waiting | undefined, later: Waiting): Waiting {
  return earlier && earlier.itemId !== later.itemId ? later : orcaUiMergeEdits(earlier, later)
}

/** A chat's edits waiting to save: one send per surface at a time, edits made meanwhile ride the
 *  next one, and a failed send's edits wait under newer ones to retry. */
export type Drain = {
  host: OrcaUiCardHost
  /** Whether the host keeps edits; null until a read (the view's or the drain's own) answers. */
  keeps: boolean | null
  waiting: Map<string, Waiting>
  inFlight: Set<string>
  failures: number
  timer: ReturnType<typeof setTimeout> | undefined
  /** Views showing the chat, told when the host refuses a surface's edits as too large. */
  refused: Set<(surfaceId: string) => void>
}

const drains = new Map<string, Drain>()

export function drainFor(chatKey: string, host: OrcaUiCardHost): Drain {
  let drain = drains.get(chatKey)
  if (!drain) {
    drain = {
      host,
      keeps: null,
      waiting: new Map(),
      inFlight: new Set(),
      failures: 0,
      timer: undefined,
      refused: new Set()
    }
    drains.set(chatKey, drain)
  }
  drain.host = host
  return drain
}

export function releaseIdleDrain(chatKey: string, drain: Drain): void {
  if (
    drain.waiting.size === 0 &&
    drain.inFlight.size === 0 &&
    drain.refused.size === 0 &&
    drain.timer === undefined &&
    drains.get(chatKey) === drain
  ) {
    drains.delete(chatKey)
  }
}

/** A read answered: send what waits, or drop it where the host keeps nothing. */
export function settleCardDrain(chatKey: string, drain: Drain, keeps: boolean): void {
  drain.keeps = keeps
  drain.failures = 0
  if (!keeps) {
    drain.waiting.clear()
    releaseIdleDrain(chatKey, drain)
    return
  }
  for (const surfaceId of drain.waiting.keys()) {
    if (!drain.inFlight.has(surfaceId)) {
      void sendCardEdit(chatKey, drain, surfaceId)
    }
  }
}

export function enqueueCardEdit(
  chatKey: string,
  drain: Drain,
  surfaceId: string,
  edit: Waiting
): void {
  if (drain.keeps === false) {
    return
  }
  drain.waiting.set(surfaceId, mergeWaiting(drain.waiting.get(surfaceId), edit))
  if (drain.keeps === null) {
    // Nobody has asked the host yet (or the view left before it answered): ask from here.
    retryCardDrain(chatKey, drain, 0)
  } else if (!drain.inFlight.has(surfaceId)) {
    void sendCardEdit(chatKey, drain, surfaceId)
  }
}

async function sendCardEdit(chatKey: string, drain: Drain, surfaceId: string): Promise<void> {
  const next = drain.waiting.get(surfaceId)
  if (!next) {
    return
  }
  drain.waiting.delete(surfaceId)
  drain.inFlight.add(surfaceId)
  const { base, at: atItemId, patches, itemId } = next
  const result = await drain.host
    .writeState({ surfaceId, itemId, atItemId, base, patches })
    .catch(() => null)
  drain.inFlight.delete(surfaceId)
  if (result === null) {
    const newer = drain.waiting.get(surfaceId)
    // Newer edits win; the failed ones go back under them only when made on the same revision.
    drain.waiting.set(surfaceId, newer ? mergeWaiting(next, newer) : next)
    retryCardDrain(chatKey, drain)
    return
  }
  drain.failures = 0
  // Stale and gone edits belong to a card revision or reply that no longer exists: nothing to keep.
  if (result.ok && !result.saved && result.refused === 'too-large') {
    for (const tell of drain.refused) {
      tell(surfaceId)
    }
  }
  if (drain.waiting.has(surfaceId)) {
    void sendCardEdit(chatKey, drain, surfaceId)
  } else {
    releaseIdleDrain(chatKey, drain)
  }
}

/** Tries again later: the capability read while it is unknown, otherwise the waiting writes. */
function retryCardDrain(chatKey: string, drain: Drain, delay?: number): void {
  if (drain.timer !== undefined) {
    return
  }
  if (drain.failures >= MAX_FAILURES) {
    // The host has been unreachable for a long time: stop rather than retry forever.
    drain.waiting.clear()
    drain.failures = 0
    releaseIdleDrain(chatKey, drain)
    return
  }
  drain.timer = setTimeout(
    () => {
      drain.timer = undefined
      if (drain.keeps !== null) {
        for (const surfaceId of drain.waiting.keys()) {
          if (!drain.inFlight.has(surfaceId)) {
            void sendCardEdit(chatKey, drain, surfaceId)
          }
        }
        return
      }
      const [probe] = drain.waiting.keys()
      if (probe === undefined) {
        releaseIdleDrain(chatKey, drain)
        return
      }
      drain.host.readStates([probe]).then(
        (result) => {
          if (drain.keeps === null) {
            settleCardDrain(chatKey, drain, result?.ok === true)
          }
        },
        () => retryCardDrain(chatKey, drain)
      )
    },
    delay ?? Math.min(RETRY_MS * 2 ** drain.failures, RETRY_MAX_MS)
  )
  if (delay === undefined) {
    drain.failures += 1
  }
}
