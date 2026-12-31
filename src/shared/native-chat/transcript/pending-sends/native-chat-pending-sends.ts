import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatPendingMatchKey } from './native-chat-pending-occurrence'
import { reconcilePendingSends } from './native-chat-pending-reconciliation'

// Each candidate row can match against every open send.
export const NATIVE_CHAT_PENDING_SEND_LIMIT = 8

export type NativeChatPendingSend = {
  id: string
  /** Definite send outcome; absent while the send is simply awaiting its transcript row. */
  delivery?: 'unconfirmed' | 'rejected'
  recovery?: true
  /** The same text was sent again after this failed, so it never claims a row. */
  superseded?: true
  /** A rejected send whose Enter had left. Only the notice changes: it is matched like any rejected one. */
  mayHaveArrived?: { since: number; shown?: true }
  /** Sent into a working turn from outside the chat, so no transcript row bounds it. */
  outsideChat?: true
  /** When a write's acknowledgment was lost, so a remount keeps the original hold deadline. */
  writeUnconfirmedAt?: number
  /** A server never confirmed it. Only the notice changes: matching still treats it as in flight. */
  unanswered?: { since: number; shown?: true }
  text: string
  imagePaths?: string[]
  /** Client clock at send time; display placement never compares it with the host clock. */
  sentAt: number
  /** Host working epoch observed at send time; absent for an idle send, null for an unknown epoch. */
  queuedDuringWorkingEpoch?: number | null
  /** Match only after the last authoritative row at send time so repeated prompts cannot bind older turns. */
  afterMessageId?: string | null
  /** Timestamp of that boundary in the transcript host's clock domain. */
  afterMessageTimestamp?: number | null
  /** An authoritative empty read proves all session rows are newer; loading or absent sessions cannot claim this. */
  afterEmptyTranscriptSessionId?: string
  /** 1-based occurrence among identical sends sharing the same boundary. */
  matchingOccurrence?: number
  /** Shared time boundary when that message boundary is unavailable. */
  matchingAfterTimestamp?: number
  /** Pathless image rows already claimed by pruned sends, so this send cannot reclaim them. */
  claimedImageRowIds?: readonly string[]
  /** User rows already claimed by exact-matched pruned sends, excluded from glued reuse. */
  claimedUserRowIds?: readonly string[]
  /** User rows already claimed by glued pruned sends, excluded from both exact and glued reuse. */
  claimedGluedRowIds?: readonly string[]
}

export function rejectNativeChatPendingSend<T extends NativeChatPendingSend>(
  entries: T[],
  id: string
): T[] {
  const index = entries.findIndex((entry) => entry.id === id)
  const failed = entries[index]
  if (!failed || failed.delivery === 'rejected') {
    return entries
  }
  // A later duplicate was numbered before this write failed and must still match its own row.
  const key = nativeChatPendingMatchKey(failed)
  return entries.map((entry, i) => {
    if (i === index) {
      return { ...entry, delivery: 'rejected' }
    }
    return i > index && entry.matchingOccurrence && nativeChatPendingMatchKey(entry) === key
      ? { ...entry, matchingOccurrence: Math.max(1, entry.matchingOccurrence - 1) }
      : entry
  })
}

/** Release claims from other provider sessions so resumed history cannot retire a newer identical send. */
export function releaseEmptyTranscriptClaims(
  pending: NativeChatPendingSend[],
  sessionId: string | null
): NativeChatPendingSend[] {
  if (
    !pending.some(
      (entry) =>
        entry.afterEmptyTranscriptSessionId !== undefined &&
        entry.afterEmptyTranscriptSessionId !== sessionId
    )
  ) {
    return pending
  }
  return pending.map((entry) => {
    if (
      entry.afterEmptyTranscriptSessionId === undefined ||
      entry.afterEmptyTranscriptSessionId === sessionId
    ) {
      return entry
    }
    const { afterEmptyTranscriptSessionId: _released, ...rest } = entry
    return rest
  })
}

function carriedRowClaims(
  pending: readonly NativeChatPendingSend[],
  field: 'claimedImageRowIds' | 'claimedUserRowIds' | 'claimedGluedRowIds'
): Set<string> {
  return new Set(pending.flatMap((entry) => entry[field] ?? []))
}

/** Keep echoes until a later non-user turn to avoid first-turn flashes during transient empty reads. */
export function prunePendingSends<T extends NativeChatPendingSend>(
  pending: T[],
  messages: readonly NativeChatMessage[]
): T[] {
  if (pending.length === 0) {
    return pending
  }
  const claimedImageRows = carriedRowClaims(pending, 'claimedImageRowIds')
  const claimedExactRows = carriedRowClaims(pending, 'claimedUserRowIds')
  const claimedGluedRows = carriedRowClaims(pending, 'claimedGluedRowIds')
  const carriedImageCount = claimedImageRows.size
  const carriedExactCount = claimedExactRows.size
  const carriedGluedCount = claimedGluedRows.size
  // Lost Enter can glue sends into one transcript row; retire them after the assistant advances.
  const entries = reconcilePendingSends(
    pending,
    messages,
    claimedImageRows,
    claimedExactRows,
    claimedGluedRows,
    true
  )
  const kept = entries.filter((state) => !state.retired)
  if (kept.length === pending.length) {
    return pending
  }
  const carryImages = claimedImageRows.size > 0 ? [...claimedImageRows] : null
  const carryExact = claimedExactRows.size > 0 ? [...claimedExactRows] : null
  const carryGlued = claimedGluedRows.size > 0 ? [...claimedGluedRows] : null
  return kept.map((state) => {
    const entry = pending[state.index]!
    const nextOccurrence =
      state.gluedReduced > 0 && entry.matchingOccurrence !== undefined
        ? Math.max(1, entry.matchingOccurrence - state.gluedReduced)
        : undefined
    const withImageClaims =
      carryImages !== null &&
      Boolean(entry.imagePaths?.length) &&
      (claimedImageRows.size !== carriedImageCount ||
        (entry.claimedImageRowIds?.length ?? 0) < carryImages.length)
    const withExactClaims =
      carryExact !== null &&
      (claimedExactRows.size !== carriedExactCount ||
        (entry.claimedUserRowIds?.length ?? 0) < carryExact.length)
    const withGluedClaims =
      carryGlued !== null &&
      (claimedGluedRows.size !== carriedGluedCount ||
        (entry.claimedGluedRowIds?.length ?? 0) < carryGlued.length)
    if (!withImageClaims && !withExactClaims && !withGluedClaims && nextOccurrence === undefined) {
      return entry
    }
    return {
      ...entry,
      ...(withImageClaims ? { claimedImageRowIds: carryImages } : {}),
      ...(withExactClaims ? { claimedUserRowIds: carryExact } : {}),
      ...(withGluedClaims ? { claimedGluedRowIds: carryGlued } : {}),
      ...(nextOccurrence !== undefined ? { matchingOccurrence: nextOccurrence } : {})
    }
  })
}

/** Drops a message whose row may be too old to be read: a later turn began, or the read starts after the send. */
export function retireOutsideSends(
  pending: NativeChatPendingSend[],
  messages: readonly NativeChatMessage[],
  turnEpoch: number | null,
  hasMore: boolean
): NativeChatPendingSend[] {
  // A remote host's clock can run ahead, so the time counts only when older rows were left unread.
  const unreadUntil = hasMore ? (messages[0]?.timestamp ?? 0) : 0
  const last = messages.at(-1)
  // An empty read proves no later turn is still unread, so only the same turn keeps the send.
  const laterTurnUnread = last !== undefined && (last.timestamp ?? 0) <= (turnEpoch ?? 0)
  const waits = (entry: NativeChatPendingSend) =>
    !entry.outsideChat ||
    (unreadUntil <= entry.sentAt &&
      (entry.queuedDuringWorkingEpoch === turnEpoch || laterTurnUnread))
  return pending.every(waits) ? pending : pending.filter(waits)
}

/** Sends whose transcript row has not landed yet; exact and glued matches both hide an echo. */
export function visibleNativeChatPendingSends<T extends NativeChatPendingSend>(
  pending: T[],
  existingMessages: readonly NativeChatMessage[]
): T[] {
  if (pending.length === 0) {
    return pending
  }
  const entries = matchNativeChatPendingSends(pending, existingMessages)
  return entries.flatMap((state) => (state.retired ? [] : [pending[state.index]!]))
}

// Hide glued echoes once their user row exists, before assistant advancement permits pruning.
export function matchNativeChatPendingSends(
  pending: readonly NativeChatPendingSend[],
  existingMessages: readonly NativeChatMessage[]
) {
  return reconcilePendingSends(
    pending,
    existingMessages,
    carriedRowClaims(pending, 'claimedImageRowIds'),
    carriedRowClaims(pending, 'claimedUserRowIds'),
    carriedRowClaims(pending, 'claimedGluedRowIds'),
    false
  )
}

export function nativeChatPendingSendPlacement(
  entry: Pick<NativeChatPendingSend, 'queuedDuringWorkingEpoch'>,
  workingEpoch?: number | null
): 'active' | 'queued' {
  return entry.queuedDuringWorkingEpoch !== undefined &&
    workingEpoch !== undefined &&
    (entry.queuedDuringWorkingEpoch === null ||
      workingEpoch === null ||
      entry.queuedDuringWorkingEpoch === workingEpoch)
    ? 'queued'
    : 'active'
}

/** Scrape-source echoes yield to real transcript rows. */
export function pendingSendsAsMessages(
  pending: NativeChatPendingSend[],
  existingMessages: readonly NativeChatMessage[] = [],
  workingEpoch?: number | null
): NativeChatMessage[] {
  return visibleNativeChatPendingSends(pending, existingMessages).map((entry) => ({
    id: `pending:${entry.id}`,
    role: 'user' as const,
    blocks: [
      ...(entry.imagePaths ?? []).map((path) => ({ type: 'image-ref' as const, path })),
      ...(entry.text.trim().length > 0 ? [{ type: 'text' as const, text: entry.text }] : [])
    ],
    timestamp: entry.sentAt,
    pendingSend: nativeChatPendingSendPlacement(entry, workingEpoch),
    source: 'scrape' as const
  }))
}

export function isPendingMessageId(id: string): boolean {
  return id.startsWith('pending:')
}

export function isLaunchPromptMessageId(id: string): boolean {
  return id.startsWith('launch-pending:')
}

/** Shown before the transcript has it (a pending send or a launch prompt): its id goes away once
 *  the transcript's own row arrives, whether or not a delivery notice is showing. */
export function isNativeChatTemporaryUserMessage(
  message: Pick<NativeChatMessage, 'id' | 'pendingSend'>
): boolean {
  return (
    message.pendingSend !== undefined ||
    isPendingMessageId(message.id) ||
    isLaunchPromptMessageId(message.id)
  )
}
