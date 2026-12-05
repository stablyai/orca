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
const NONE: ReadonlyMap<string, OrcaUiSavedState> = new Map()

type Pending = { timer: ReturnType<typeof setTimeout>; flush: () => void; edits: OrcaUiSavedState }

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
    // Edits waiting for the host's answer, merged per surface, so a long wait sends one write each.
    const queued = useRef(new Map<string, OrcaUiSavedState & { itemId: string }>())
    const [readRound, setReadRound] = useState(0)
    const retryRef = useRef<(run: () => void) => void>(() => undefined)

    useEffect(() => {
      setStates(NONE)
      asked.current = new Set()
      let settle: (value: boolean) => void = () => undefined
      const promise = new Promise<boolean>((resolve) => {
        settle = resolve
      })
      keeps.current = host ? { promise, settle } : null
      queued.current = new Map()
      const writes = pending.current
      let retry: ReturnType<typeof setTimeout> | undefined
      retryRef.current = (run) => {
        clearTimeout(retry)
        retry = setTimeout(run, RETRY_MS)
      }
      return () => {
        clearTimeout(retry)
        // Leaving the chat sends what's still waiting, to the chat it was typed in.
        for (const write of writes.values()) {
          clearTimeout(write.timer)
          write.flush()
        }
        writes.clear()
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
            retryRef.current(() => setReadRound((round) => round + 1))
          }
        }
      )
    }, [host, readRound, surfaceIds])

    // Kept only for surfaces the chat still shows.
    const shown = useMemo(() => {
      const kept = [...states].filter(([id]) => surfaces.has(id))
      return kept.length === states.size ? states : new Map(kept)
    }, [states, surfaces])

    const write = useCallback(
      (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => {
        const itemId = madeInRef.current.get(surfaceId)
        const kept = keeps.current
        if (!host || !kept || !itemId) {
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
          const waiting = queued.current
          const earlier = waiting.get(surfaceId)
          waiting.set(surfaceId, {
            ...orcaUiMergeEdits(earlier, edits.base, edits.patches),
            itemId
          })
          if (earlier) {
            // Already waiting on the host's answer: that send takes these edits too.
            return
          }
          void kept.promise
            .then((ok) => {
              const send = waiting.get(surfaceId)
              waiting.delete(surfaceId)
              return ok && send ? host.writeState({ surfaceId, ...send }) : null
            })
            .catch(() => undefined)
        }
        pending.current.set(surfaceId, { timer: setTimeout(flush, WRITE_DELAY_MS), flush, edits })
      },
      [host]
    )
    return { states: shown, write }
  }
}
