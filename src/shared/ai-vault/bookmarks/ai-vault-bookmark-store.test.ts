import { describe, expect, it } from 'vitest'
import {
  AI_VAULT_BOOKMARKS_LIMIT_REACHED,
  AI_VAULT_BOOKMARKS_MAX_COUNT,
  mutateAiVaultBookmarkState,
  type AiVaultBookmarkMutation,
  type AiVaultBookmarkState
} from './ai-vault-bookmarks'
import { createAiVaultBookmarkStore, type AiVaultBookmarkBackend } from './ai-vault-bookmark-store'

const UNSUPPORTED = 'update required'
const isUnsupported = (error: unknown): boolean =>
  error instanceof Error && error.message === UNSUPPORTED

const session = { agent: 'claude', sessionId: 'abc', cwd: '/home/me/app' } as const
const key = 'claude:abc'

/** A host whose writes resolve only when the test says so. */
function fakeHost(initial: AiVaultBookmarkState = { bookmarks: [] }) {
  let state = initial
  const writes: { mutation: AiVaultBookmarkMutation; settle: (ok: boolean) => void }[] = []
  let push: ((state: unknown) => void) | null = null
  const backend: AiVaultBookmarkBackend = {
    read: async () => state,
    isUnsupported,
    mutate: (mutation) => {
      const { promise, resolve, reject } = Promise.withResolvers<AiVaultBookmarkState>()
      writes.push({
        mutation,
        settle: (ok) => {
          if (!ok) {
            reject(new Error('offline'))
            return
          }
          state = mutateAiVaultBookmarkState(state, mutation, 1)
          resolve(state)
        }
      })
      return promise
    },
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
    pushFromAnotherClient: (next: AiVaultBookmarkState) => {
      state = next
      push?.(next)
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

  it("puts the host's list back when a write fails", async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const saving = store.setBookmarked(session, true)
    host.writes[0].settle(false)
    await expect(saving).rejects.toThrow('offline')
    await store.refresh()
    expect(store.getSnapshot().keys.has(key)).toBe(false)
  })

  it('keeps the latest toggle when an earlier write answers last', async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    const adding = store.setBookmarked(session, true)
    const removing = store.setBookmarked(session, false)
    host.writes[1].settle(true)
    await removing
    host.writes[0].settle(true)
    await adding
    expect(store.getSnapshot().keys.has(key)).toBe(false)
  })

  it("shows another client's bookmark when the host pushes it", async () => {
    const host = fakeHost()
    const store = await readyStore(host.backend)

    host.pushFromAnotherClient({
      bookmarks: [{ agent: 'codex', sessionId: 'from-phone', cwd: null, bookmarkedAt: 5 }]
    })
    expect(store.getSnapshot().keys.has('codex:from-phone')).toBe(true)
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

  it('tries again after a passing outage instead of hiding bookmarks', async () => {
    let reachable = false
    const store = await readyStore({
      read: async () => {
        if (!reachable) {
          throw new Error('Not connected')
        }
        return { bookmarks: [{ agent: 'claude', sessionId: 'abc', cwd: null, bookmarkedAt: 1 }] }
      },
      mutate: () => Promise.reject(new Error('Not connected')),
      isUnsupported
    })
    expect(store.getSnapshot().status).toBe('idle')

    reachable = true
    await store.refresh()
    expect(store.getSnapshot().status).toBe('ready')
    expect(store.getSnapshot().keys.has(key)).toBe(true)
  })

  it("drops the previous host's bookmarks when another host answers", async () => {
    let host = 'a'
    const store = await readyStore({
      read: async () => {
        if (host === 'b') {
          throw new Error(UNSUPPORTED)
        }
        return { bookmarks: [{ agent: 'claude', sessionId: 'abc', cwd: null, bookmarkedAt: 1 }] }
      },
      mutate: () => Promise.reject(new Error('unused')),
      isUnsupported,
      hostKey: () => host
    })
    expect(store.getSnapshot().keys.has(key)).toBe(true)

    host = 'b'
    await store.refresh()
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
    const host = fakeHost(full)
    const store = await readyStore(host.backend)

    await expect(store.setBookmarked(session, true)).rejects.toThrow(
      AI_VAULT_BOOKMARKS_LIMIT_REACHED
    )
    expect(host.writes).toHaveLength(0)
    expect(store.getSnapshot().keys.has(key)).toBe(false)
    expect(store.getSnapshot().bookmarks).toHaveLength(AI_VAULT_BOOKMARKS_MAX_COUNT)
  })
})
