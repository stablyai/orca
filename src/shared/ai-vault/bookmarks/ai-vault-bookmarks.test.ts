import { describe, expect, it } from 'vitest'
import {
  AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH,
  AI_VAULT_BOOKMARKS_MAX_COUNT,
  aiVaultBookmarkScanScope,
  mutateAiVaultBookmarkState,
  normalizeAiVaultBookmarkState
} from './ai-vault-bookmarks'

const add = (sessionId: string, cwd: string | null = '/repo') =>
  ({ kind: 'add', bookmark: { agent: 'claude', sessionId, cwd } }) as const

describe('ai vault bookmarks', () => {
  it('adds and removes one session without touching the others', () => {
    let state = mutateAiVaultBookmarkState(undefined, add('a'), 1)
    state = mutateAiVaultBookmarkState(state, add('b'), 2)
    state = mutateAiVaultBookmarkState(state, { kind: 'remove', agent: 'claude', sessionId: 'a' })
    expect(state).toEqual({
      bookmarks: [{ agent: 'claude', sessionId: 'b', cwd: '/repo', bookmarkedAt: 2 }]
    })
  })

  it('treats the same session id under another agent as another session', () => {
    let state = mutateAiVaultBookmarkState(undefined, add('a'), 1)
    state = mutateAiVaultBookmarkState(
      state,
      { kind: 'add', bookmark: { agent: 'codex', sessionId: 'a', cwd: null } },
      2
    )
    expect(state.bookmarks.map((bookmark) => bookmark.agent)).toEqual(['claude', 'codex'])
  })

  it('keeps two bookmarks apart when a colon could join their agent and id the same way', () => {
    let state = mutateAiVaultBookmarkState(
      undefined,
      { kind: 'add', bookmark: { agent: 'claude:team', sessionId: 's1', cwd: null } },
      1
    )
    state = mutateAiVaultBookmarkState(
      state,
      { kind: 'add', bookmark: { agent: 'claude', sessionId: 'team:s1', cwd: null } },
      2
    )
    expect(state.bookmarks).toHaveLength(2)
    state = mutateAiVaultBookmarkState(state, {
      kind: 'remove',
      agent: 'claude',
      sessionId: 'team:s1'
    })
    expect(state.bookmarks.map((bookmark) => bookmark.agent)).toEqual(['claude:team'])
  })

  it('keeps the first date when a session is bookmarked twice', () => {
    let state = mutateAiVaultBookmarkState(undefined, add('a'), 1)
    state = mutateAiVaultBookmarkState(state, add('b'), 2)
    state = mutateAiVaultBookmarkState(state, add('a', '/moved'), 3)
    expect(state.bookmarks).toEqual([
      { agent: 'claude', sessionId: 'a', cwd: '/moved', bookmarkedAt: 1 },
      { agent: 'claude', sessionId: 'b', cwd: '/repo', bookmarkedAt: 2 }
    ])
  })

  it('reads damaged state as the valid bookmarks it still holds', () => {
    expect(
      normalizeAiVaultBookmarkState({
        bookmarks: [
          { agent: 'claude', sessionId: 'a', cwd: '/a', bookmarkedAt: 1 },
          { agent: 'claude', sessionId: 'a', cwd: '/b', bookmarkedAt: 2 },
          { agent: '', sessionId: 'c', cwd: '/c', bookmarkedAt: 3 },
          { agent: 'codex', sessionId: 'd', cwd: 7, bookmarkedAt: 4 },
          { agent: 'codex', sessionId: 'e', bookmarkedAt: 'soon' },
          null
        ]
      })
    ).toEqual({
      bookmarks: [
        { agent: 'claude', sessionId: 'a', cwd: '/a', bookmarkedAt: 1 },
        { agent: 'codex', sessionId: 'd', cwd: null, bookmarkedAt: 4 }
      ]
    })
    expect(normalizeAiVaultBookmarkState('nope')).toEqual({ bookmarks: [] })
  })

  it('drops the oldest bookmarks past the cap', () => {
    const bookmarks = Array.from({ length: AI_VAULT_BOOKMARKS_MAX_COUNT + 2 }, (_, index) => ({
      agent: 'claude',
      sessionId: String(index),
      cwd: null,
      // Stored out of order: the cap goes by date, not position.
      bookmarkedAt: AI_VAULT_BOOKMARKS_MAX_COUNT + 2 - index
    }))
    const kept = normalizeAiVaultBookmarkState({ bookmarks }).bookmarks
    expect(kept).toHaveLength(AI_VAULT_BOOKMARKS_MAX_COUNT)
    expect(kept.some((bookmark) => bookmark.bookmarkedAt <= 2)).toBe(false)
  })

  it('scans only the bookmarked folders when every bookmark has one and they fit', () => {
    const { bookmarks } = normalizeAiVaultBookmarkState({
      bookmarks: [
        { agent: 'claude', sessionId: 'a', cwd: '/x', bookmarkedAt: 1 },
        { agent: 'claude', sessionId: 'b', cwd: '/x', bookmarkedAt: 2 },
        { agent: 'claude', sessionId: 'c', cwd: '/y', bookmarkedAt: 3 }
      ]
    })
    expect(aiVaultBookmarkScanScope(bookmarks, 2)).toEqual({
      scopePaths: ['/x', '/y'],
      scopeOnly: true
    })
    expect(aiVaultBookmarkScanScope(bookmarks, 1)).toEqual({ scopePaths: ['/x'], scopeOnly: false })
    expect(
      aiVaultBookmarkScanScope(
        [...bookmarks, { agent: 'codex', sessionId: 'd', cwd: null, bookmarkedAt: 4 }],
        8
      ).scopeOnly
    ).toBe(false)
    expect(aiVaultBookmarkScanScope([], 8)).toEqual({ scopePaths: [], scopeOnly: false })
  })

  it('sets and clears a note without moving the bookmark', () => {
    let state = mutateAiVaultBookmarkState(undefined, add('a'), 1)
    const note = (value: string | null) =>
      ({ kind: 'note', agent: 'claude', sessionId: 'a', note: value }) as const
    state = mutateAiVaultBookmarkState(state, note('ask Dana'), 5)
    expect(state.bookmarks).toEqual([
      { agent: 'claude', sessionId: 'a', cwd: '/repo', bookmarkedAt: 1, note: 'ask Dana' }
    ])
    state = mutateAiVaultBookmarkState(state, note(null), 6)
    expect(state.bookmarks).toEqual([
      { agent: 'claude', sessionId: 'a', cwd: '/repo', bookmarkedAt: 1 }
    ])
  })

  it('never revives a removed bookmark through its note', () => {
    const state = mutateAiVaultBookmarkState(
      { bookmarks: [] },
      { kind: 'note', agent: 'claude', sessionId: 'gone', note: 'late edit' }
    )
    expect(state.bookmarks).toEqual([])
  })

  it('keeps a note when the session is bookmarked again, and restores one an add carries', () => {
    let state = mutateAiVaultBookmarkState(
      undefined,
      { kind: 'add', bookmark: { agent: 'claude', sessionId: 'a', cwd: '/repo', note: 'why' } },
      1
    )
    state = mutateAiVaultBookmarkState(state, add('a', '/moved'), 2)
    expect(state.bookmarks[0]).toMatchObject({ cwd: '/moved', note: 'why' })
  })

  it('drops a damaged note but keeps its bookmark', () => {
    const state = normalizeAiVaultBookmarkState({
      bookmarks: [
        {
          agent: 'claude',
          sessionId: 'a',
          cwd: null,
          bookmarkedAt: 1,
          note: 'x'.repeat(AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH + 1)
        },
        { agent: 'claude', sessionId: 'b', cwd: null, bookmarkedAt: 2, note: 7 }
      ]
    })
    expect(state.bookmarks.map((bookmark) => bookmark.note)).toEqual([undefined, undefined])
  })
})
