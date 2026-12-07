import { describe, expect, it } from 'vitest'
import {
  AI_VAULT_BOOKMARKS_LIMIT_REACHED,
  AI_VAULT_BOOKMARKS_MAX_COUNT,
  aiVaultBookmarkKey,
  mutateAiVaultBookmarkState,
  type AiVaultBookmarkState
} from './ai-vault-bookmarks'
import { createAiVaultBookmarkStore, type AiVaultBookmarkBackend } from './ai-vault-bookmark-store'

const UNSUPPORTED = 'update required'
const isUnsupported = (error: unknown): boolean =>
  error instanceof Error && error.message === UNSUPPORTED

const session = { agent: 'claude', sessionId: 'abc', cwd: '/home/me/app' } as const
const other = { agent: 'codex', sessionId: 'from-phone', cwd: null } as const
const key = aiVaultBookmarkKey(session)
const otherKey = aiVaultBookmarkKey(other)

type Reply = { settle: (ok: boolean) => void }

/**
 * A host that applies each change as it arrives, like the desktop's main process, and answers
 * only when the test says so. `answerReads: false` holds reads the same way.
 */
function fakeHost({
  initial = { bookmarks: [] },
  answerReads = true
}: { initial?: AiVaultBookmarkState; answerReads?: boolean } = {}) {
  let state: AiVaultBookmarkState = initial
  let now = 1
  const writes: Reply[] = []
  const reads: Reply[] = []
  let push: ((state: unknown) => void) | null = null
  let failReads = false
  const backend: AiVaultBookmarkBackend = {
    read: () => {
      if (failReads) {
        return Promise.reject(new Error('offline'))
      }
      const seen = state
      if (answerReads) {
        return Promise.resolve(seen)
      }
      const { promise, resolve } = Promise.withResolvers<unknown>()
      reads.push({ settle: () => resolve(seen) })
      return promise
    },
    mutate: (mutation) => {
      const before = state
      state = mutateAiVaultBookmarkState(state, mutation, now++)
      const after = state
      const { promise, resolve, reject } = Promise.withResolvers<unknown>()
      writes.push({
        settle: (ok) => {
          if (ok) {
            resolve(after)
            return
          }
          state = before
          reject(new Error('offline'))
        }
      })
      return promise
    },
    isUnsupported,
    subscribe: (onState) => {
      push = onState
      return () => {
        push = null
      }
    }
  }
  return {
    backend,
    writes,
    reads,
    failReads: (fail: boolean) => {
      failReads = fail
    },
    /** Another client's change, which the host pushes to this one. */
    changeFromAnotherClient: (change: Parameters<typeof mutateAiVaultBookmarkState>[1]) => {
      state = mutateAiVaultBookmarkState(state, change, now++)
      push?.(state)
    }
  }
}

async function readyStore(backend: AiVaultBookmarkBackend) {
  const store = createAiVaultBookmarkStore(backend)
  store.subscribe(() => {})
  await store.refresh()
  return store
}

describe('ai vault session bookmark store', () => {
  it('shows a bookmark at once and keeps it once the host saves it', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const saving = store.setBookmarked(session, true)
    expect(store.getSnapshot().keys.has(key)).toBe(true)

    host.writes[0].settle(true)
    await saving
    expect(store.getSnapshot().bookmarks).toEqual([
      { agent: 'claude', sessionId: 'abc', cwd: '/home/me/app', bookmarkedAt: 1 }
    ])
  })

  it('drops a refused change even when the host cannot be read again', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const saving = store.setBookmarked(session, true)
    host.failReads(true)
    host.writes[0].settle(false)
    await expect(saving).rejects.toThrow('offline')
    expect(store.getSnapshot().keys.has(key)).toBe(false)
    expect(store.getSnapshot().status).toBe('ready')
  })

  it('keeps the latest toggle when an earlier write answers last', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const adding = store.setBookmarked(session, true)
    const removing = store.setBookmarked(session, false)
    host.writes[1].settle(true)
    await removing
    expect(store.getSnapshot().keys.has(key)).toBe(false)
    host.writes[0].settle(true)
    await adding
    expect(store.getSnapshot().keys.has(key)).toBe(false)
  })

  it("shows another client's bookmark when the host pushes it", async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    host.changeFromAnotherClient({ kind: 'add', bookmark: other })
    expect(store.getSnapshot().keys.has(otherKey)).toBe(true)
  })

  it("keeps another client's bookmark pushed while this client's write is unanswered", async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const saving = store.setBookmarked(session, true)
    host.changeFromAnotherClient({ kind: 'add', bookmark: other })
    // The reply was made before the other client's change, so it lacks that bookmark.
    host.writes[0].settle(true)
    await saving
    expect([...store.getSnapshot().keys].sort()).toEqual([key, otherKey].sort())
  })

  it('keeps a pushed bookmark when a read that started before it answers later', async () => {
    const host = fakeHost({ answerReads: false })
    const store = createAiVaultBookmarkStore(host.backend)
    store.subscribe(() => {})
    const first = store.refresh()
    host.reads[0].settle(true)
    await first

    const refreshing = store.refresh()
    host.changeFromAnotherClient({ kind: 'add', bookmark: other })
    host.reads[1].settle(true)
    await refreshing
    expect(store.getSnapshot().keys.has(otherKey)).toBe(true)
  })

  it('offers no bookmarks on a host that cannot keep them', async () => {
    const store = await readyStore({
      read: () => Promise.reject(new Error(UNSUPPORTED)),
      mutate: () => Promise.reject(new Error(UNSUPPORTED)),
      isUnsupported
    })
    expect(store.getSnapshot().status).toBe('unavailable')
    await store.setBookmarked(session, true)
    expect(store.getSnapshot().keys.size).toBe(0)
    expect(createAiVaultBookmarkStore(null).getSnapshot().status).toBe('unavailable')
  })

  it('offers a retry after a passing outage instead of hiding bookmarks', async () => {
    const host = fakeHost({ initial: { bookmarks: [{ ...session, bookmarkedAt: 1 }] } })
    host.failReads(true)
    const store = await readyStore(host.backend)
    expect(store.getSnapshot().status).toBe('error')

    host.failReads(false)
    await store.refresh()
    expect(store.getSnapshot().status).toBe('ready')
    expect(store.getSnapshot().keys.has(key)).toBe(true)
  })

  it("never shows or answers with the previous host's bookmarks after a switch", async () => {
    let active = 'a'
    const reads: Record<string, Reply[]> = { a: [], b: [] }
    const lists: Record<string, AiVaultBookmarkState> = {
      a: { bookmarks: [{ ...session, bookmarkedAt: 1 }] },
      b: { bookmarks: [] }
    }
    const store = createAiVaultBookmarkStore({
      read: () => {
        const asked = active
        const { promise, resolve } = Promise.withResolvers<unknown>()
        reads[asked].push({ settle: () => resolve(lists[asked]) })
        return promise
      },
      mutate: () => Promise.reject(new Error('unused')),
      isUnsupported,
      hostKey: () => active
    })
    store.subscribe(() => {})
    const first = store.refresh()
    reads.a[0].settle(true)
    await first
    expect(store.getSnapshot().keys.has(key)).toBe(true)

    // Host A is still answering a refresh when the client switches to host B.
    const late = store.refresh()
    active = 'b'
    expect(store.getSnapshot().keys.size).toBe(0)
    await store.setBookmarked(session, false)
    const switched = store.refresh()
    reads.a[1].settle(true)
    await late
    expect(store.getSnapshot().keys.size).toBe(0)

    reads.b[0].settle(true)
    await switched
    expect(store.getSnapshot().status).toBe('ready')
    expect(store.getSnapshot().keys.size).toBe(0)
  })

  it('keeps every acknowledged bookmark when replies answer out of order and the host then goes quiet', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const first = store.setBookmarked(session, true)
    const second = store.setBookmarked(other, true)
    host.failReads(true)
    host.writes[0].settle(true)
    await first
    host.writes[1].settle(true)
    await second
    await store.refresh().catch(() => {})
    expect([...store.getSnapshot().keys].sort()).toEqual([key, otherKey].sort())
  })

  it('keeps an acknowledged removal when the earlier add answers first', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const adding = store.setBookmarked(session, true)
    const removing = store.setBookmarked(session, false)
    host.failReads(true)
    host.writes[0].settle(true)
    await adding
    expect(store.getSnapshot().keys.has(key)).toBe(false)
    host.writes[1].settle(true)
    await removing
    await store.refresh().catch(() => {})
    expect(store.getSnapshot().keys.has(key)).toBe(false)
  })

  it('hides an acknowledged removal’s earlier add once a read covers the removal', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const adding = store.setBookmarked(session, true)
    const removing = store.setBookmarked(session, false)
    host.changeFromAnotherClient({ kind: 'add', bookmark: other })
    host.writes[1].settle(true)
    await removing
    // The add is still unanswered; the host applied it before the removal.
    await store.refresh()
    expect(store.getSnapshot().keys.has(key)).toBe(false)
    host.writes[0].settle(true)
    await adding
    expect(store.getSnapshot().keys.has(key)).toBe(false)
  })

  it('drops an answered bookmark that another client removes while it is being confirmed', async () => {
    const host = fakeHost({ answerReads: false })
    const store = createAiVaultBookmarkStore(host.backend)
    store.subscribe(() => {})
    const first = store.refresh()
    host.reads[0].settle(true)
    await first

    const adding = store.setBookmarked(session, true)
    host.changeFromAnotherClient({ kind: 'add', bookmark: other })
    host.writes[0].settle(true)
    await adding
    const confirming = store.refresh()
    host.changeFromAnotherClient({
      kind: 'remove',
      agent: session.agent,
      sessionId: session.sessionId
    })
    // This read saw the bookmark, but the removal's push arrived before it answered.
    host.reads[1].settle(true)
    await confirming
    // The store reads again on its own; nothing else would clear the answered add.
    expect(host.reads).toHaveLength(3)
    const again = store.refresh()
    host.reads[2].settle(true)
    await again
    expect(store.getSnapshot().keys.has(key)).toBe(false)
  })

  it('hides bookmarks when the host refuses a write as unsupported after a good read', async () => {
    const store = await readyStore({
      read: async () => ({ bookmarks: [] }),
      mutate: () => Promise.reject(new Error(UNSUPPORTED)),
      isUnsupported
    })
    await expect(store.setBookmarked(session, true)).rejects.toThrow(UNSUPPORTED)
    expect(store.getSnapshot().status).toBe('unavailable')
    expect(store.getSnapshot().keys.size).toBe(0)
  })

  it('refuses a new bookmark at the cap without sending it', async () => {
    const full: AiVaultBookmarkState = {
      bookmarks: Array.from({ length: AI_VAULT_BOOKMARKS_MAX_COUNT }, (_, index) => ({
        agent: 'codex',
        sessionId: `s${index}`,
        cwd: null,
        bookmarkedAt: index
      }))
    }
    const host = fakeHost({ initial: full })
    const store = await readyStore(host.backend)

    await expect(store.setBookmarked(session, true)).rejects.toThrow(
      AI_VAULT_BOOKMARKS_LIMIT_REACHED
    )
    expect(host.writes).toHaveLength(0)
    expect(store.getSnapshot().keys.has(key)).toBe(false)
    expect(store.getSnapshot().bookmarks).toHaveLength(AI_VAULT_BOOKMARKS_MAX_COUNT)
  })

  it('shows a note at once and keeps it once the host saves it', async () => {
    const host = fakeHost({
      initial: { bookmarks: [{ ...session, bookmarkedAt: 1 }] }
    })
    const store = await readyStore(host.backend)
    const noting = store.setNote(session, '  ask Dana  ')
    expect(store.getSnapshot().bookmarks[0].note).toBe('ask Dana')
    host.writes[0].settle(true)
    await noting
    await store.refresh()
    expect(store.getSnapshot().bookmarks[0].note).toBe('ask Dana')
  })

  it('puts the previous note back when the host refuses a new one, keeping the bookmark', async () => {
    const host = fakeHost({
      initial: { bookmarks: [{ ...session, bookmarkedAt: 1, note: 'before' }] }
    })
    const store = await readyStore(host.backend)
    const noting = store.setNote(session, 'after')
    host.writes[0].settle(false)
    await expect(noting).rejects.toThrow('offline')
    expect(store.getSnapshot().status).toBe('ready')
    expect(store.getSnapshot().bookmarks[0].note).toBe('before')
  })

  it('sends nothing for a note on a session that is not bookmarked', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)
    await store.setNote(session, 'orphan')
    expect(host.writes).toHaveLength(0)
  })
})
