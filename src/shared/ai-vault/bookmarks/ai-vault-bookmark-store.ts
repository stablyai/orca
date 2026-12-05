// The client-side bookmark list shared by the desktop renderer and the mobile app; no DOM or React here.
import {
  aiVaultBookmarkKey,
  mutateAiVaultBookmarkState,
  normalizeAiVaultBookmarkState,
  type AiVaultBookmark,
  type AiVaultBookmarkMutation,
  type AiVaultBookmarkRef,
  type AiVaultBookmarkState
} from './ai-vault-bookmarks'

/**
 * The host that keeps the list: the desktop over IPC, or a paired client's host over RPC. Replies
 * are the host's raw list; the store normalizes them, so a newer host's extra fields never break it.
 */
export type AiVaultBookmarkBackend = {
  read: () => Promise<unknown>
  mutate: (mutation: AiVaultBookmarkMutation) => Promise<unknown>
  /** Whether a failed call means the host predates bookmarks, rather than a passing outage. */
  isUnsupported: (error: unknown) => boolean
  /** Names the host now answering; a different host starts from an empty list. */
  hostKey?: () => string
  /**
   * Hands over the host's list whenever it may have changed, e.g. another client's edit. `onStale`
   * says it may have changed without a list to hand over, so the store reads it again.
   */
  subscribe?: (onState: (state: unknown) => void, onStale: () => void) => () => void
}

/**
 * `error`: the first read failed for a passing reason, so clients offer a retry.
 * `unavailable`: the host is too old to keep bookmarks, so clients hide the controls.
 */
export type AiVaultBookmarkStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'

export type AiVaultBookmarkSnapshot = {
  status: AiVaultBookmarkStatus
  bookmarks: readonly AiVaultBookmark[]
  keys: ReadonlySet<string>
}

export type AiVaultBookmarkStore = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => AiVaultBookmarkSnapshot
  refresh: () => Promise<void>
  setBookmarked: (
    session: AiVaultBookmarkRef & { cwd?: string | null },
    bookmarked: boolean
  ) => Promise<void>
}

const EMPTY: AiVaultBookmarkState = { bookmarks: [] }

function snapshotOf(
  status: AiVaultBookmarkStatus,
  state: AiVaultBookmarkState
): AiVaultBookmarkSnapshot {
  return {
    status,
    bookmarks: state.bookmarks,
    keys: new Set(state.bookmarks.map((bookmark) => aiVaultBookmarkKey(bookmark)))
  }
}

// Shown while another host's list is still in the store, before the new host has answered.
const HOST_CHANGED = snapshotOf('idle', EMPTY)

function sameBookmarks(a: readonly AiVaultBookmark[], b: readonly AiVaultBookmark[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (bookmark, index) =>
        aiVaultBookmarkKey(bookmark) === aiVaultBookmarkKey(b[index]) &&
        bookmark.cwd === b[index].cwd &&
        bookmark.bookmarkedAt === b[index].bookmarkedAt
    )
  )
}

/** Applies a change if it still fits: one that no longer does is refused by the host anyway. */
function applyIfFits(state: AiVaultBookmarkState, mutation: AiVaultBookmarkMutation) {
  try {
    return mutateAiVaultBookmarkState(state, mutation)
  } catch {
    return state
  }
}

/**
 * Shows the host's last confirmed list with this client's unanswered changes on top. A change
 * applies the same way to a list that already has it, so any newer host list can take the place
 * of the confirmed one. Every confirmed list bumps `generation`; a read or reply that started
 * before a newer list arrived is dropped, and the store reads again once its own writes settle.
 */
export function createAiVaultBookmarkStore(
  backend: AiVaultBookmarkBackend | null
): AiVaultBookmarkStore {
  let status: AiVaultBookmarkStatus = backend ? 'idle' : 'unavailable'
  let confirmed: AiVaultBookmarkState = EMPTY
  let host = backend?.hostKey?.()
  let generation = 0
  const pending: AiVaultBookmarkMutation[] = []
  let reconcileWhenSettled = false
  let reading: { host: string | undefined; generation: number; done: Promise<void> } | null = null
  let snapshot = snapshotOf(status, confirmed)
  const listeners = new Set<() => void>()
  let unsubscribeBackend: (() => void) | null = null

  const currentHost = (): string | undefined => backend?.hostKey?.()

  const publish = (): void => {
    const shown = pending.reduce(applyIfFits, confirmed)
    if (status === snapshot.status && sameBookmarks(shown.bookmarks, snapshot.bookmarks)) {
      return
    }
    snapshot = snapshotOf(status, shown)
    for (const listener of listeners) {
      listener()
    }
  }

  const confirm = (state: unknown): void => {
    confirmed = normalizeAiVaultBookmarkState(state)
    status = 'ready'
    generation += 1
    publish()
  }

  // Another host's list, and changes sent to it, are not this host's.
  const adoptCurrentHost = (): void => {
    const next = currentHost()
    if (next === host) {
      return
    }
    host = next
    confirmed = EMPTY
    status = 'idle'
    pending.length = 0
    reconcileWhenSettled = false
    generation += 1
    publish()
  }

  const read = async (readHost: string | undefined, startedAt: number): Promise<void> => {
    if (status === 'idle' || status === 'error') {
      status = 'loading'
      publish()
    }
    try {
      const state = await backend!.read()
      if (currentHost() !== readHost) {
        void refresh()
      } else if (generation === startedAt) {
        confirm(state)
      }
    } catch (error) {
      if (currentHost() !== readHost || generation !== startedAt) {
        return
      }
      if (backend!.isUnsupported(error)) {
        confirmed = EMPTY
        status = 'unavailable'
        pending.length = 0
        publish()
      } else if (status === 'loading') {
        // A passing outage: keep any list already shown, else offer a retry.
        status = 'error'
        publish()
      }
    }
  }

  // One read per host and list: the panel opening and its first subscriber both ask for one.
  const refresh = (): Promise<void> => {
    if (!backend) {
      return Promise.resolve()
    }
    adoptCurrentHost()
    if (!reading || reading.host !== host || reading.generation !== generation) {
      const current = { host, generation, done: Promise.resolve() }
      current.done = read(host, generation).finally(() => {
        if (reading === current) {
          reading = null
        }
      })
      reading = current
    }
    return reading.done
  }

  const applyPushed = (state: unknown): void => {
    if (status === 'ready' && currentHost() === host) {
      confirm(state)
    }
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      if (listeners.size === 1 && backend) {
        unsubscribeBackend =
          backend.subscribe?.(applyPushed, () => {
            void refresh()
          }) ?? null
        void refresh()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          unsubscribeBackend?.()
          unsubscribeBackend = null
        }
      }
    },
    getSnapshot: () => (currentHost() === host ? snapshot : HOST_CHANGED),
    refresh,
    /** Shows the change at once; a refused change drops out, leaving the host's list. */
    setBookmarked: async (session, bookmarked) => {
      if (!backend || status !== 'ready' || currentHost() !== host) {
        return
      }
      if (snapshot.keys.has(aiVaultBookmarkKey(session)) === bookmarked) {
        return
      }
      const mutation: AiVaultBookmarkMutation = bookmarked
        ? {
            kind: 'add',
            bookmark: {
              agent: session.agent,
              sessionId: session.sessionId,
              cwd: session.cwd || null
            }
          }
        : { kind: 'remove', agent: session.agent, sessionId: session.sessionId }
      // Throws at the cap before anything is sent or shown.
      mutateAiVaultBookmarkState(snapshot, mutation)
      const writeHost = host
      const startedAt = generation
      pending.push(mutation)
      publish()
      try {
        const state = await backend.mutate(mutation)
        if (currentHost() !== writeHost) {
          return
        }
        // The host applies changes in the order they were sent, so this reply holds the earlier ones too.
        const index = pending.indexOf(mutation)
        if (index !== -1) {
          pending.splice(0, index + 1)
        }
        if (generation === startedAt) {
          confirm(state)
        } else {
          // A newer list arrived first, so this reply may predate it.
          reconcileWhenSettled = true
          publish()
        }
      } catch (error) {
        const index = pending.indexOf(mutation)
        if (currentHost() === writeHost && index !== -1) {
          pending.splice(index, 1)
          reconcileWhenSettled = true
          publish()
        }
        throw error
      } finally {
        if (pending.length === 0 && reconcileWhenSettled && currentHost() === writeHost) {
          reconcileWhenSettled = false
          void refresh()
        }
      }
    }
  }
}
