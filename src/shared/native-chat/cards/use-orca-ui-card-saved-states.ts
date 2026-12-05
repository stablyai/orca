// The person's card edits on the chat's host: read for the surfaces a chat shows, written a moment
// after typing stops (and at once when the chat closes). Writes wait for the first read to say
// whether the host keeps them.
import type * as React from 'react'
import type { AgentSessionReadCardStatesResult } from '../../rpc-contract/structured-agent-session/agent-session-card-state-params'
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

export type OrcaUiCardHost = OrcaUiCardFiles & {
  /** Null when the host doesn't keep edits; throws when it can't be reached right now. */
  readStates: (surfaceIds: string[]) => Promise<AgentSessionReadCardStatesResult | null>
  writeState: (edit: {
    surfaceId: string
    itemId: string
    base: number
    patches: Record<string, OrcaUiJson>
  }) => Promise<unknown>
}

const WRITE_DELAY_MS = 400
const READ_PAGE = 100
const RETRY_MS = 5000
const RETRY_MAX_MS = 5 * 60_000
const NONE: ReadonlyMap<string, OrcaUiSavedState> = new Map()

type Pending = { timer: ReturnType<typeof setTimeout>; flush: () => void; edits: OrcaUiSavedState }
type Waiting = OrcaUiSavedState & { itemId: string }
type Writer = { enqueue: (surfaceId: string, edit: Waiting) => void }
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
    surfaces: OrcaUiSurfaces,
    madeIn: ReadonlyMap<string, string>
  ) {
    const [states, setStates] = useState(NONE)
    const asked = useRef(new Set<string>())
    const pending = useRef(new Map<string, Pending>())
    const keeps = useRef<{ promise: Promise<boolean>; settle: (keeps: boolean) => void } | null>(
      null
    )
    const madeInRef = useRef(madeIn)
    madeInRef.current = madeIn
    const hostRef = useRef(host)
    hostRef.current = host
    const writer = useRef<Writer | null>(null)
    const [readRound, setReadRound] = useState(0)
    const readRetry = useRef<Backoff | null>(null)

    useEffect(() => {
      setStates(NONE)
      asked.current = new Set()
      let settle: (value: boolean) => void = () => undefined
      const promise = new Promise<boolean>((resolve) => {
        settle = resolve
      })
      keeps.current = host ? { promise, settle } : null
      const reads = createBackoff()
      readRetry.current = reads
      // Edits waiting to go, merged per surface: one send per surface at a time, edits made
      // meanwhile ride the next one, and a failed send's edits wait under newer ones to retry.
      const waiting = new Map<string, Waiting>()
      const inFlight = new Set<string>()
      const writes = createBackoff()
      let live = true
      const send = (surfaceId: string): void => {
        inFlight.add(surfaceId)
        void promise.then(async (ok) => {
          const next = waiting.get(surfaceId)
          waiting.delete(surfaceId)
          const failed =
            ok && next && host
              ? await host.writeState({ surfaceId, ...next }).then(
                  () => false,
                  () => true
                )
              : false
          inFlight.delete(surfaceId)
          if (failed && next && live) {
            const newer = waiting.get(surfaceId)
            waiting.set(
              surfaceId,
              newer
                ? { ...orcaUiMergeEdits(next, newer.base, newer.patches), itemId: newer.itemId }
                : next
            )
            writes.schedule(resend)
            return
          }
          if (!failed) {
            writes.reset()
          }
          if (waiting.has(surfaceId) && !inFlight.has(surfaceId)) {
            send(surfaceId)
          }
        })
      }
      const resend = (): void => {
        for (const surfaceId of waiting.keys()) {
          if (!inFlight.has(surfaceId)) {
            send(surfaceId)
          }
        }
      }
      writer.current = {
        enqueue: (surfaceId, edit) => {
          waiting.set(surfaceId, {
            ...orcaUiMergeEdits(waiting.get(surfaceId), edit.base, edit.patches),
            itemId: edit.itemId
          })
          if (!inFlight.has(surfaceId)) {
            send(surfaceId)
          }
        }
      }
      const typed = pending.current
      return () => {
        live = false
        reads.stop()
        writes.stop()
        // Leaving the chat sends what's still waiting, to the chat it was typed in.
        for (const write of typed.values()) {
          clearTimeout(write.timer)
          write.flush()
        }
        typed.clear()
      }
    }, [host])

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
        const itemId = madeInRef.current.get(surfaceId)
        const sink = writer.current
        if (!host || !keeps.current || !sink || !itemId) {
          return
        }
        const previous = pending.current.get(surfaceId)
        if (previous) {
          clearTimeout(previous.timer)
        }
        // Edits since the last save travel together, so the host merges all of them.
        const edits = orcaUiMergeEdits(previous?.edits, base, patch)
        const flush = (): void => {
          pending.current.delete(surfaceId)
          sink.enqueue(surfaceId, { ...edits, itemId })
        }
        pending.current.set(surfaceId, { timer: setTimeout(flush, WRITE_DELAY_MS), flush, edits })
      },
      [host]
    )
    return { states: shown, write }
  }
}
