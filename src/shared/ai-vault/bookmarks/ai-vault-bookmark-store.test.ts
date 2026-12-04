import { describe, expect, it } from 'vitest'
import {
  mutateAiVaultBookmarkState,
  type AiVaultBookmarkMutation,
  type AiVaultBookmarkState
} from './ai-vault-bookmarks'
import { createAiVaultBookmarkStore, type AiVaultBookmarkBackend } from './ai-vault-bookmark-store'

const session = { agent: 'claude', sessionId: 'abc', cwd: '/home/me/app' } as const
const key = 'claude:abc'

/** A host whose writes resolve only when the test says so. */
function fakeHost(initial: AiVaultBookmarkState = { bookmarks: [] }) {
  let state = initial
  const writes: { mutation: AiVaultBookmarkMutation; settle: (ok: boolean) => void }[] = []
  let push: ((state: unknown) => void) | null = null
  const backend: AiVaultBookmarkBackend = {
    read: async () => state,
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
      read: () => Promise.reject(new Error('unknown_method')),
      mutate: () => Promise.reject(new Error('unknown_method'))
    })
    expect(store.getSnapshot().status).toBe('unavailable')
    await store.setBookmarked(session, true)
    expect(store.getSnapshot().keys.size).toBe(0)
    expect(createAiVaultBookmarkStore(null).getSnapshot().status).toBe('unavailable')
  })
})
