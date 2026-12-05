// The person's card edits on the chat's host: read for the surfaces a chat shows, written a moment
// after typing stops (and at once when the chat closes). Writes go through a per-chat queue that
// outlives the view: it holds them until a read says the host keeps edits (probing on its own once
// the view has gone), so an edit typed just before leaving, or whose send failed, still saves.
import type * as React from 'react'
import { orcaUiSavedStates } from './orca-ui-chat-surfaces'
import type { OrcaUiJson } from './orca-ui-data-model'
import type { OrcaUiSavedState, OrcaUiSurfaces } from './orca-ui-surface'
import {
  createBackoff,
  drainFor,
  enqueueCardEdit,
  mergeWaiting,
  releaseIdleDrain,
  settleCardDrain,
  type Backoff,
  type Drain,
  type OrcaUiCardHost,
  type Waiting
} from './orca-ui-card-edit-drain'

export type { OrcaUiCardFiles, OrcaUiCardHost } from './orca-ui-card-edit-drain'

const WRITE_DELAY_MS = 400
const READ_PAGE = 100
const NONE: ReadonlyMap<string, OrcaUiSavedState> = new Map()
const NO_SURFACES: ReadonlySet<string> = new Set()

type Pending = { timer: ReturnType<typeof setTimeout>; flush: () => void; edit: Waiting }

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
    // Each surface asked for, by the reply its revision ended in then: a new anchor asks again.
    const asked = useRef(new Map<string, string>())
    const readSeq = useRef(0)
    const latestRead = useRef(new Map<string, number>())
    const pending = useRef(new Map<string, Pending>())
    const repliesRef = useRef({ madeIn, lastIn })
    repliesRef.current = { madeIn, lastIn }
    const hostRef = useRef(host)
    hostRef.current = host
    const drainRef = useRef<Drain | null>(null)
    const [readRound, setReadRound] = useState(0)
    const readRetry = useRef<Backoff | null>(null)

    useEffect(() => {
      setStates(NONE)
      setUnsaved(NO_SURFACES)
      asked.current = new Map()
      latestRead.current = new Map()
      const reads = createBackoff()
      readRetry.current = reads
      if (!host || chatKey === null) {
        drainRef.current = null
        return () => reads.stop()
      }
      const drain = drainFor(chatKey, host)
      drainRef.current = drain
      const tell = (surfaceId: string): void =>
        setUnsaved((current) =>
          current.has(surfaceId) ? current : new Set(current).add(surfaceId)
        )
      drain.refused.add(tell)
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

    // Reads surfaces not asked for at their current anchor, a page at a time.
    const anchors = useMemo(
      () => [...surfaces.keys()].map((id) => [id, lastIn.get(id) ?? ''] as const),
      [lastIn, surfaces]
    )
    useEffect(() => {
      const fresh = anchors.filter(([id, at]) => asked.current.get(id) !== at).slice(0, READ_PAGE)
      const drain = drainRef.current
      if (!host || !drain || chatKey === null || fresh.length === 0) {
        return
      }
      fresh.forEach(([id, at]) => asked.current.set(id, at))
      const ids = fresh.map(([id]) => id)
      const round = (readSeq.current += 1)
      ids.forEach((id) => latestRead.current.set(id, round))
      host.readStates(ids).then(
        (result) => {
          if (drain.keeps === null || drain.keeps !== (result?.ok === true)) {
            settleCardDrain(chatKey, drain, result?.ok === true)
          }
          // An answer for a chat this view has left belongs to that chat.
          if (hostRef.current !== host) {
            return
          }
          readRetry.current?.reset()
          if (result?.ok) {
            const read = orcaUiSavedStates(result.states)
            // A surface read again with nothing saved loses what an earlier anchor had.
            setStates((current) => {
              const next = new Map(current)
              for (const id of ids) {
                // A slower, older read of the same surface never covers a newer answer.
                if (latestRead.current.get(id) !== round) {
                  continue
                }
                const state = read.get(id)
                if (state) {
                  next.set(id, state)
                } else {
                  next.delete(id)
                }
              }
              return next
            })
          }
          if (result) {
            setReadRound((round) => round + 1)
          }
        },
        () => {
          // Asked again a little later: contact may come back.
          if (hostRef.current === host) {
            ids.forEach((id) => asked.current.delete(id))
            readRetry.current?.schedule(() => setReadRound((round) => round + 1))
          }
        }
      )
    }, [anchors, chatKey, host, readRound])

    // Saved edits and asked ids go when their surface leaves the shown history, so they don't pile up.
    useEffect(() => {
      setStates((current) => {
        const kept = [...current].filter(([id]) => surfaces.has(id))
        return kept.length === current.size ? current : new Map(kept)
      })
      for (const id of asked.current.keys()) {
        if (!surfaces.has(id)) {
          asked.current.delete(id)
          latestRead.current.delete(id)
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
        const at = repliesRef.current.lastIn.get(surfaceId) ?? itemId
        const drain = drainRef.current
        if (!host || chatKey === null || !drain || !itemId || !at) {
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
        const edit = mergeWaiting(previous?.edit, { base, at, itemId, patches: patch })
        const flush = (): void => {
          pending.current.delete(surfaceId)
          enqueueCardEdit(chatKey, drainFor(chatKey, host), surfaceId, edit)
        }
        pending.current.set(surfaceId, { timer: setTimeout(flush, WRITE_DELAY_MS), flush, edit })
      },
      [chatKey, host]
    )
    return { states: shown, write, unsaved }
  }
}
