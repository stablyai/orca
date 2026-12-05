// The person's card edits on the chat's host: read for the surfaces a chat shows, written a moment
// after typing stops (and at once when the chat closes). Writes wait for the first read to say
// whether the host keeps them, then go through a per-chat queue that outlives the view, so an edit
// whose send failed still saves after the person leaves the chat.
import type * as React from 'react'
import type {
  AgentSessionReadCardStatesResult,
  AgentSessionWriteCardStateResult
} from '../../rpc-contract/structured-agent-session/agent-session-card-state-params'
import { orcaUiSavedStates } from './orca-ui-chat-surfaces'
import type { OrcaUiJson } from './orca-ui-data-model'
import { orcaUiMergeEdits, type OrcaUiSavedState, type OrcaUiSurfaces } from './orca-ui-surface'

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

const WRITE_DELAY_MS = 400
const READ_PAGE = 100
const RETRY_MS = 5000
const RETRY_MAX_MS = 5 * 60_000
/** Unanswered sends in a row before a chat's waiting edits are given up (about 40 minutes). */
const MAX_WRITE_FAILURES = 12
const NONE: ReadonlyMap<string, OrcaUiSavedState> = new Map()
const NO_SURFACES: ReadonlySet<string> = new Set()

type Pending = { timer: ReturnType<typeof setTimeout>; flush: () => void; edits: OrcaUiSavedState }
type Waiting = Omit<CardEdit, 'surfaceId'>
type Backoff = { schedule: (run: () => void) => void; reset: () => void; stop: () => void }

/** One retry timer that waits longer after each failure, while the host stays unreachable. */
function createBackoff(): Backoff {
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

/** A chat's edits waiting to save, merged per surface: one send per surface at a time, edits made
 *  meanwhile ride the next one, and a failed send's edits wait under newer ones to retry. */
type Drain = {
  host: OrcaUiCardHost
  waiting: Map<string, Waiting>
  inFlight: Set<string>
  failures: number
  timer: ReturnType<typeof setTimeout> | undefined
  /** Views showing the chat, told when the host refuses a surface's edits as too large. */
  refused: Set<(surfaceId: string) => void>
}

const drains = new Map<string, Drain>()

function drainFor(chatKey: string, host: OrcaUiCardHost): Drain {
  let drain = drains.get(chatKey)
  if (!drain) {
    drain = {
      host,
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

function releaseIdleDrain(chatKey: string, drain: Drain): void {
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

function mergeWaiting(older: Waiting | undefined, newer: Waiting): Waiting {
  return {
    ...orcaUiMergeEdits(older, newer.base, newer.patches),
    itemId: newer.itemId,
    atItemId: newer.atItemId
  }
}

function enqueueCardEdit(chatKey: string, drain: Drain, surfaceId: string, edit: Waiting): void {
  drain.waiting.set(surfaceId, mergeWaiting(drain.waiting.get(surfaceId), edit))
  if (!drain.inFlight.has(surfaceId)) {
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
  const result = await drain.host.writeState({ surfaceId, ...next }).catch(() => null)
  drain.inFlight.delete(surfaceId)
  if (result === null) {
    const newer = drain.waiting.get(surfaceId)
    drain.waiting.set(surfaceId, newer ? mergeWaiting(next, newer) : next)
    retryCardEdits(chatKey, drain)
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

function retryCardEdits(chatKey: string, drain: Drain): void {
  if (drain.timer !== undefined) {
    return
  }
  if (drain.failures >= MAX_WRITE_FAILURES) {
    // The host has been unreachable for a long time: stop rather than retry forever.
    drain.waiting.clear()
    drain.failures = 0
    releaseIdleDrain(chatKey, drain)
    return
  }
  drain.timer = setTimeout(
    () => {
      drain.timer = undefined
      for (const surfaceId of drain.waiting.keys()) {
        if (!drain.inFlight.has(surfaceId)) {
          void sendCardEdit(chatKey, drain, surfaceId)
        }
      }
    },
    Math.min(RETRY_MS * 2 ** drain.failures, RETRY_MAX_MS)
  )
  drain.failures += 1
}

/** Built with the caller's own React (see createOrcaUiChatCardHooks). */
export function createOrcaUiSavedStatesHook({
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
}: Pick<typeof React, 'useCallback' | 'useEffect' | 'useMemo' | 'useRef' | 'useState'>) {
  return function useOrcaUiSavedStates(
    host: OrcaUiCardHost | null,
    chatKey: string | null,
    surfaces: OrcaUiSurfaces,
    madeIn: ReadonlyMap<string, string>,
    lastIn: ReadonlyMap<string, string>
  ) {
    const [states, setStates] = useState(NONE)
    const [unsaved, setUnsaved] = useState(NO_SURFACES)
    const asked = useRef(new Set<string>())
    const pending = useRef(new Map<string, Pending>())
    const keeps = useRef<{ promise: Promise<boolean>; settle: (keeps: boolean) => void } | null>(
      null
    )
    const repliesRef = useRef({ madeIn, lastIn })
    repliesRef.current = { madeIn, lastIn }
    const hostRef = useRef(host)
    hostRef.current = host
    const sink = useRef<((surfaceId: string, edit: Waiting) => void) | null>(null)
    const [readRound, setReadRound] = useState(0)
    const readRetry = useRef<Backoff | null>(null)

    useEffect(() => {
      setStates(NONE)
      setUnsaved(NO_SURFACES)
      asked.current = new Set()
      let settle: (value: boolean) => void = () => undefined
      const promise = new Promise<boolean>((resolve) => {
        settle = resolve
      })
      keeps.current = host ? { promise, settle } : null
      const reads = createBackoff()
      readRetry.current = reads
      if (!host || chatKey === null) {
        sink.current = null
        return () => reads.stop()
      }
      const drain = drainFor(chatKey, host)
      const tell = (surfaceId: string): void =>
        setUnsaved((current) =>
          current.has(surfaceId) ? current : new Set(current).add(surfaceId)
        )
      drain.refused.add(tell)
      sink.current = (surfaceId, edit) => {
        void promise.then((ok) => {
          if (ok) {
            enqueueCardEdit(chatKey, drainFor(chatKey, host), surfaceId, edit)
          }
        })
      }
      const typed = pending.current
      return () => {
        reads.stop()
        drain.refused.delete(tell)
        // Leaving the chat sends what's still waiting, to the chat it was typed in.
        for (const write of typed.values()) {
          clearTimeout(write.timer)
          write.flush()
        }
        typed.clear()
        releaseIdleDrain(chatKey, drain)
      }
    }, [chatKey, host])

    // Reads surfaces not asked for yet, a page at a time, until every shown surface has been asked.
    const surfaceIds = useMemo(() => [...surfaces.keys()], [surfaces])
    useEffect(() => {
      const fresh = surfaceIds.filter((id) => !asked.current.has(id)).slice(0, READ_PAGE)
      const kept = keeps.current
      if (!host || !kept || fresh.length === 0) {
        return
      }
      fresh.forEach((id) => asked.current.add(id))
      host.readStates(fresh).then(
        (result) => {
          kept.settle(result?.ok === true)
          // An answer for a chat this view has left belongs to that chat.
          if (hostRef.current !== host) {
            return
          }
          readRetry.current?.reset()
          if (result?.ok && result.states.length > 0) {
            const read = orcaUiSavedStates(result.states)
            setStates((current) => new Map([...current, ...read]))
          }
          if (result) {
            setReadRound((round) => round + 1)
          }
        },
        () => {
          // Asked again a little later: contact may come back.
          if (hostRef.current === host) {
            fresh.forEach((id) => asked.current.delete(id))
            readRetry.current?.schedule(() => setReadRound((round) => round + 1))
          }
        }
      )
    }, [host, readRound, surfaceIds])

    // Saved edits and asked ids go when their surface leaves the shown history, so they don't pile up.
    useEffect(() => {
      setStates((current) => {
        const kept = [...current].filter(([id]) => surfaces.has(id))
        return kept.length === current.size ? current : new Map(kept)
      })
      for (const id of asked.current) {
        if (!surfaces.has(id)) {
          asked.current.delete(id)
        }
      }
    }, [surfaces])

    // Kept only for surfaces the chat still shows.
    const shown = useMemo(() => {
      const kept = [...states].filter(([id]) => surfaces.has(id))
      return kept.length === states.size ? states : new Map(kept)
    }, [states, surfaces])

    const write = useCallback(
      (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => {
        const itemId = repliesRef.current.madeIn.get(surfaceId)
        const atItemId = repliesRef.current.lastIn.get(surfaceId) ?? itemId
        const send = sink.current
        if (!host || !keeps.current || !send || !itemId || !atItemId) {
          return
        }
        setUnsaved((current) => {
          if (!current.has(surfaceId)) {
            return current
          }
          const next = new Set(current)
          next.delete(surfaceId)
          return next
        })
        const previous = pending.current.get(surfaceId)
        if (previous) {
          clearTimeout(previous.timer)
        }
        // Edits since the last save travel together, so the host merges all of them.
        const edits = orcaUiMergeEdits(previous?.edits, base, patch)
        const flush = (): void => {
          pending.current.delete(surfaceId)
          send(surfaceId, { ...edits, itemId, atItemId })
        }
        pending.current.set(surfaceId, { timer: setTimeout(flush, WRITE_DELAY_MS), flush, edits })
      },
      [host]
    )
    return { states: shown, write, unsaved }
  }
}
