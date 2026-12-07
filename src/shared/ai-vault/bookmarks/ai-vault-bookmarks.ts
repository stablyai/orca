// Bookmarks live in the host's UI state, so the desktop, its web clients and paired phones share one list.
// Kept free of zod: the mobile app imports this module.

export const AI_VAULT_BOOKMARKS_MAX_COUNT = 500
export const AI_VAULT_BOOKMARK_AGENT_MAX_LENGTH = 64
export const AI_VAULT_BOOKMARK_SESSION_ID_MAX_LENGTH = 512
export const AI_VAULT_BOOKMARK_CWD_MAX_LENGTH = 4096
export const AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH = 500
export const AI_VAULT_BOOKMARKS_UPDATE_REQUIRED = 'Update Orca on this host to bookmark sessions.'
export const AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED =
  'Update Orca on this host to add notes to bookmarks.'
export const AI_VAULT_BOOKMARKS_LIMIT_REACHED = 'Bookmark limit reached.'

/**
 * The cwd lets a scan find the session again once it ages out of the recent list. `note` is the
 * user's own reminder of why they kept it; absent when there is none.
 */
export type AiVaultBookmark = {
  agent: string
  sessionId: string
  cwd: string | null
  bookmarkedAt: number
  note?: string
}

export type AiVaultBookmarkState = { bookmarks: AiVaultBookmark[] }

export type AiVaultBookmarkRef = { agent: string; sessionId: string }

/**
 * `add` without a note keeps an existing bookmark's note; Undo passes the removed note back.
 * `note` with `null` clears it, and changes nothing once the bookmark is gone.
 */
export type AiVaultBookmarkMutation =
  | { kind: 'add'; bookmark: AiVaultBookmarkRef & { cwd: string | null; note?: string } }
  | ({ kind: 'remove' } & AiVaultBookmarkRef)
  | ({ kind: 'note'; note: string | null } & AiVaultBookmarkRef)

/**
 * Agent and provider session id, without the host: a row's host id is relative to the client
 * (`local` on the desktop is `runtime:<id>` in its web client), and the transcript path can move.
 * Encoded as a pair, so an agent or id that contains `:` can't stand for another bookmark.
 */
export function aiVaultBookmarkKey(ref: AiVaultBookmarkRef): string {
  return JSON.stringify([ref.agent, ref.sessionId])
}

function boundedText(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value !== '' && value.length <= maxLength ? value : null
}

/** Keeps the valid, distinct bookmarks, oldest first; the cap only guards against damaged state. */
export function normalizeAiVaultBookmarkState(value: unknown): AiVaultBookmarkState {
  const entries: unknown =
    value && typeof value === 'object' && 'bookmarks' in value ? value.bookmarks : null
  if (!Array.isArray(entries)) {
    return { bookmarks: [] }
  }
  const seen = new Set<string>()
  const bookmarks: AiVaultBookmark[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      continue
    }
    const {
      agent: rawAgent,
      sessionId: rawSessionId,
      cwd,
      bookmarkedAt,
      note
    }: {
      agent?: unknown
      sessionId?: unknown
      cwd?: unknown
      bookmarkedAt?: unknown
      note?: unknown
    } = entry
    const agent = boundedText(rawAgent, AI_VAULT_BOOKMARK_AGENT_MAX_LENGTH)
    const sessionId = boundedText(rawSessionId, AI_VAULT_BOOKMARK_SESSION_ID_MAX_LENGTH)
    if (
      !agent ||
      !sessionId ||
      typeof bookmarkedAt !== 'number' ||
      !Number.isFinite(bookmarkedAt)
    ) {
      continue
    }
    const key = aiVaultBookmarkKey({ agent, sessionId })
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const keptNote = boundedText(note, AI_VAULT_BOOKMARK_NOTE_MAX_LENGTH)
    bookmarks.push({
      agent,
      sessionId,
      cwd: boundedText(cwd, AI_VAULT_BOOKMARK_CWD_MAX_LENGTH),
      bookmarkedAt,
      ...(keptNote ? { note: keptNote } : {})
    })
  }
  bookmarks.sort((a, b) => a.bookmarkedAt - b.bookmarkedAt)
  return { bookmarks: bookmarks.slice(-AI_VAULT_BOOKMARKS_MAX_COUNT) }
}

/**
 * Applies one change on the host, so two clients editing at once never drop each other's bookmarks.
 * A new bookmark past the cap is refused, as Jira saved filters are, rather than evicting another.
 */
export function mutateAiVaultBookmarkState(
  current: unknown,
  mutation: AiVaultBookmarkMutation,
  now: number = Date.now()
): AiVaultBookmarkState {
  const { bookmarks } = normalizeAiVaultBookmarkState(current)
  const key = aiVaultBookmarkKey(mutation.kind === 'add' ? mutation.bookmark : mutation)
  const rest = bookmarks.filter((bookmark) => aiVaultBookmarkKey(bookmark) !== key)
  if (mutation.kind === 'remove') {
    return { bookmarks: rest }
  }
  const existing = bookmarks.find((bookmark) => aiVaultBookmarkKey(bookmark) === key)
  if (mutation.kind === 'note') {
    // A note never revives a bookmark another client removed meanwhile.
    if (!existing) {
      return { bookmarks }
    }
    const { note: _dropped, ...withoutNote } = existing
    return normalizeAiVaultBookmarkState({
      bookmarks: [...rest, mutation.note ? { ...withoutNote, note: mutation.note } : withoutNote]
    })
  }
  if (!existing && bookmarks.length >= AI_VAULT_BOOKMARKS_MAX_COUNT) {
    throw new Error(AI_VAULT_BOOKMARKS_LIMIT_REACHED)
  }
  const { agent, sessionId, cwd } = mutation.bookmark
  const note = mutation.bookmark.note ?? existing?.note
  return normalizeAiVaultBookmarkState({
    // Re-adding an existing bookmark keeps its date and, unless a note is given, its note.
    bookmarks: [
      ...rest,
      {
        agent,
        sessionId,
        cwd,
        bookmarkedAt: existing?.bookmarkedAt ?? now,
        ...(note ? { note } : {})
      }
    ]
  })
}

/**
 * Where a Bookmarks view scans: the bookmarked sessions' folders alone when every bookmark has one
 * and they fit the scope-path cap, else those folders on top of the recent list.
 */
export function aiVaultBookmarkScanScope(
  bookmarks: readonly AiVaultBookmark[],
  maxScopePaths: number
): { scopePaths: string[]; scopeOnly: boolean } {
  const scopePaths = [
    ...new Set(bookmarks.flatMap((bookmark) => (bookmark.cwd ? [bookmark.cwd] : [])))
  ]
  return {
    scopePaths: scopePaths.slice(0, maxScopePaths),
    scopeOnly:
      bookmarks.length > 0 &&
      bookmarks.every((bookmark) => bookmark.cwd !== null) &&
      scopePaths.length <= maxScopePaths
  }
}
