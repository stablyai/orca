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

/** The host that keeps the list: the desktop over IPC, or a paired client's host over RPC. */
export type AiVaultBookmarkBackend = {
  read: () => Promise<AiVaultBookmarkState>
  mutate: (mutation: AiVaultBookmarkMutation) => Promise<AiVaultBookmarkState>
  /** Hands over the host's list whenever it may have changed, e.g. another client's edit. */
  subscribe?: (onState: (state: unknown) => void) => () => void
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
  let snapshot: AiVaultBookmarkSnapshot = snapshotOf(backend ? 'idle' : 'unavailable', {
    bookmarks: []
  })
  // Bumped by every local change, so a reply that predates the latest change never overwrites it.
  let revision = 0
  let pendingMutations = 0
  const listeners = new Set<() => void>()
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

  const refresh = async (): Promise<void> => {
    if (!backend) {
      return
    }
    const startedAt = revision
    if (snapshot.status === 'idle') {
      publish({ ...snapshot, status: 'loading' })
    }
    try {
      const state = normalizeAiVaultBookmarkState(await backend.read())
      if (revision === startedAt) {
        publish(snapshotOf('ready', state))
      }
    } catch {
      // A host without the bookmark methods: hide the controls rather than offer ones that fail.
      if (revision === startedAt && snapshot.status !== 'ready') {
        publish(snapshotOf('unavailable', { bookmarks: [] }))
      }
    }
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
        unsubscribeBackend = backend.subscribe?.(applyPushed) ?? null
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
      revision += 1
      const ownRevision = revision
      pendingMutations += 1
      publish(snapshotOf('ready', mutateAiVaultBookmarkState(snapshot, mutation)))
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
