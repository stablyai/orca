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

/** `unavailable`: the host is too old to keep bookmarks, so clients hide the controls. */
export type AiVaultBookmarkStatus = 'idle' | 'loading' | 'ready' | 'unavailable'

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

export function createAiVaultBookmarkStore(
  backend: AiVaultBookmarkBackend | null
): AiVaultBookmarkStore {
  let snapshot: AiVaultBookmarkSnapshot = snapshotOf(backend ? 'idle' : 'unavailable', EMPTY)
  // Bumped by every local change, so a reply that predates the latest change never overwrites it.
  let revision = 0
  let pendingMutations = 0
  let hostKey = backend?.hostKey?.()
  const listeners = new Set<() => void>()
  let reading: { revision: number; done: Promise<void> } | null = null
  let unsubscribeBackend: (() => void) | null = null

  const publish = (next: AiVaultBookmarkSnapshot): void => {
    if (next.status === snapshot.status && sameBookmarks(next.bookmarks, snapshot.bookmarks)) {
      return
    }
    snapshot = next
    for (const listener of listeners) {
      listener()
    }
  }

  const read = async (host: AiVaultBookmarkBackend): Promise<void> => {
    const nextHostKey = host.hostKey?.()
    if (nextHostKey !== hostKey) {
      // Another host's bookmarks are not this one's: drop them before reading.
      hostKey = nextHostKey
      revision += 1
      publish(snapshotOf('idle', EMPTY))
    }
    const startedAt = revision
    if (snapshot.status === 'idle') {
      publish(snapshotOf('loading', EMPTY))
    }
    try {
      const state = normalizeAiVaultBookmarkState(await host.read())
      if (revision === startedAt) {
        publish(snapshotOf('ready', state))
      }
    } catch (error) {
      if (revision !== startedAt) {
        return
      }
      if (host.isUnsupported(error)) {
        publish(snapshotOf('unavailable', EMPTY))
      } else if (snapshot.status === 'loading') {
        // A passing outage: the next refresh or focus tries again.
        publish(snapshotOf('idle', EMPTY))
      }
    }
  }

  // One read at a time: the panel opening and its first subscriber both ask for one. A read begun
  // before a local change would be discarded, so that change gets a read of its own.
  const refresh = (): Promise<void> => {
    if (!backend) {
      return Promise.resolve()
    }
    if (reading?.revision !== revision) {
      const current = { revision, done: Promise.resolve() }
      current.done = read(backend).finally(() => {
        if (reading === current) {
          reading = null
        }
      })
      reading = current
    }
    return reading.done
  }

  const applyPushed = (state: unknown): void => {
    if (pendingMutations === 0 && snapshot.status === 'ready') {
      publish(snapshotOf('ready', normalizeAiVaultBookmarkState(state)))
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
    getSnapshot: () => snapshot,
    refresh,
    /** Applies the change at once, then takes the host's list; a failed write restores the host's list. */
    setBookmarked: async (session, bookmarked) => {
      if (!backend || snapshot.status !== 'ready') {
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
      const applied = mutateAiVaultBookmarkState(snapshot, mutation)
      revision += 1
      const ownRevision = revision
      pendingMutations += 1
      publish(snapshotOf('ready', applied))
      try {
        const state = normalizeAiVaultBookmarkState(await backend.mutate(mutation))
        if (revision === ownRevision) {
          publish(snapshotOf('ready', state))
        }
      } catch (error) {
        revision += 1
        void refresh()
        throw error
      } finally {
        pendingMutations -= 1
      }
    }
  }
}
