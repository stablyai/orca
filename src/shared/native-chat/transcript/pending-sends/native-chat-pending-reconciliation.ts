import {
  pendingPiecesRepresentedByUserRow,
  prepareGluedPendingPiece,
  type GluedPendingPiece
} from './native-chat-glued-pending-match'
import { isImageRefBlock, type NativeChatMessage } from '../../native-chat-types'
import {
  normalizedNativeChatUserMessageLines,
  normalizedNativeChatUserMessageText
} from '../images/native-chat-image-transcript-markers'
import {
  nativeChatPendingContentKey,
  nativeChatPendingMatchKey,
  nativeChatPendingMatchingAfter,
  nativeChatPendingOccurrence,
  nativeChatUserMessageContentKeyFromText,
  normalizeNativeChatPendingText,
  pastedImagePathPrefixes
} from './native-chat-pending-occurrence'
import type { NativeChatPendingSend } from './native-chat-pending-sends'

type PreparedUserRow = {
  readonly id: string
  readonly message: NativeChatMessage
  readonly messageIndex: number
  readonly normalizedText: string | null
  lines?: readonly string[]
}

export type PendingReconcileEntry = {
  readonly index: number
  readonly contentKey: string
  readonly matchKey: string
  readonly baseOccurrence: number
  readonly pathPrefixes: readonly string[]
  readonly boundaryIndex: number | null
  exactSeen: number
  gluedReduced: number
  retired: boolean
  piece?: GluedPendingPiece
}

function messageIsAfterPendingTimestamp(
  message: NativeChatMessage,
  pending: NativeChatPendingSend
): boolean {
  // Timestampless transcripts must still retire echoes or queued bubbles remain pinned forever.
  if (message.timestamp === null) {
    return true
  }
  const boundary = nativeChatPendingMatchingAfter(pending)
  // Exclude ties to existing transcript-clock boundaries; local send-time boundaries stay inclusive.
  return pending.afterMessageTimestamp == null
    ? message.timestamp >= boundary
    : message.timestamp > boundary
}

function resolveBoundaryIndex(
  afterMessageId: string | null | undefined,
  messageIndexById: ReadonlyMap<string, number>
): number | null {
  if (typeof afterMessageId !== 'string') {
    return null
  }
  return messageIndexById.get(afterMessageId) ?? null
}

function rowIsAfterBoundary(
  row: PreparedUserRow,
  entry: NativeChatPendingSend,
  boundaryIndex: number | null,
  treatUndefinedAsNull: boolean
): boolean {
  const afterId =
    treatUndefinedAsNull && entry.afterMessageId === undefined ? null : entry.afterMessageId
  if (afterId === undefined) {
    return true
  }
  if (afterId === null) {
    // Why: the send time is this client's clock and row timestamps are the host's (#11519).
    return entry.afterEmptyTranscriptSessionId
      ? true
      : messageIsAfterPendingTimestamp(row.message, entry)
  }
  if (boundaryIndex !== null) {
    return row.messageIndex > boundaryIndex
  }
  // If paging drops the boundary, use send time rather than binding arbitrary older identical prompts.
  return messageIsAfterPendingTimestamp(row.message, entry)
}

// Pathless image rows (Claude queued prompts) cannot name their send, so each is claimed once, oldest send first.
// Failed or uncertain writes never claim one, so another send's image cannot hide them.
function claimPathlessImageRow(
  entry: NativeChatPendingSend,
  userRows: readonly PreparedUserRow[],
  boundaryIndex: number | null,
  claimed: Set<string>
): boolean {
  const count = entry.imagePaths?.filter(Boolean).length ?? 0
  if (
    count === 0 ||
    // Only a real row boundary or a proven-empty session; client-clock boundaries could bind old images.
    (typeof entry.afterMessageId !== 'string' && !entry.afterEmptyTranscriptSessionId) ||
    entry.delivery !== undefined ||
    entry.writeUnconfirmedAt !== undefined ||
    normalizeNativeChatPendingText(entry.text)
  ) {
    return false
  }
  const row = userRows.find((candidate) => {
    if (
      claimed.has(candidate.id) ||
      !rowIsAfterBoundary(candidate, entry, boundaryIndex, false) ||
      candidate.normalizedText !== null
    ) {
      return false
    }
    const images = candidate.message.blocks.filter(isImageRefBlock)
    return images.length === count && images.every((image) => !image.path)
  })
  if (row) {
    claimed.add(row.id)
  }
  return Boolean(row)
}

/** Normalize each transcript user row once and reconcile exact and glued sends in transcript order. */
export function reconcilePendingSends<T extends NativeChatPendingSend>(
  pending: T[],
  messages: readonly NativeChatMessage[],
  claimedImageRows: Set<string>,
  claimedExactRows: Set<string>,
  claimedGluedRows: Set<string>,
  advancedOnly: boolean
): PendingReconcileEntry[] {
  const limit = advancedOnly
    ? messages.findLastIndex((message) => message.role !== 'user')
    : messages.length
  const messageIndexById = new Map<string, number>()
  const userRows: PreparedUserRow[] = []
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!
    messageIndexById.set(message.id, i)
    if (i < limit && message.role === 'user') {
      userRows.push({
        id: message.id,
        message,
        messageIndex: i,
        normalizedText: normalizedNativeChatUserMessageText(message)
      })
    }
  }
  const consumed = new Map<string, number>()
  const entries: PendingReconcileEntry[] = pending.map((entry, index) => {
    const matchKey = nativeChatPendingMatchKey(entry)
    const used = consumed.get(matchKey) ?? 0
    const baseOccurrence = nativeChatPendingOccurrence(entry, used)
    consumed.set(matchKey, Math.max(used, baseOccurrence))
    return {
      index,
      contentKey: nativeChatPendingContentKey(entry),
      matchKey,
      baseOccurrence,
      pathPrefixes: pastedImagePathPrefixes(entry.imagePaths),
      boundaryIndex: resolveBoundaryIndex(entry.afterMessageId, messageIndexById),
      exactSeen: 0,
      gluedReduced: 0,
      retired: false
    }
  })

  for (const row of userRows) {
    // A row already claimed by a glued match cannot satisfy any exact or glued send again.
    if (claimedGluedRows.has(row.id)) {
      continue
    }
    let claimedByExact = false
    let matchedWholeSend = false
    for (const state of entries) {
      if (state.retired) {
        continue
      }
      const entry = pending[state.index]!
      if (!rowIsAfterBoundary(row, entry, state.boundaryIndex, false)) {
        continue
      }
      const rowKey = nativeChatUserMessageContentKeyFromText(
        row.message,
        row.normalizedText,
        entry.imagePaths,
        state.pathPrefixes
      )
      if (rowKey !== state.contentKey) {
        continue
      }
      matchedWholeSend = true
      state.exactSeen += 1
      const needed = Math.max(1, state.baseOccurrence - state.gluedReduced)
      if (state.exactSeen >= needed) {
        state.retired = true
        claimedByExact = true
      }
    }
    if (claimedByExact) {
      claimedExactRows.add(row.id)
      continue
    }
    if (!row.normalizedText || matchedWholeSend || claimedExactRows.has(row.id)) {
      continue
    }
    const openPieces: GluedPendingPiece[] = []
    for (const state of entries) {
      if (state.retired) {
        continue
      }
      const entry = pending[state.index]!
      if (!rowIsAfterBoundary(row, entry, state.boundaryIndex, true)) {
        continue
      }
      state.piece ??= prepareGluedPendingPiece(state.index, entry.text, state.pathPrefixes)
      if (state.piece.text.length > 0 || state.piece.pathPrefixes.length > 0) {
        openPieces.push(state.piece)
      }
    }
    if (openPieces.length === 0 || (openPieces.length === 1 && !openPieces[0]!.continuation)) {
      continue
    }
    row.lines ??= normalizedNativeChatUserMessageLines(row.message)
    const matched = pendingPiecesRepresentedByUserRow(openPieces, {
      text: row.normalizedText,
      lines: row.lines
    })
    if (matched.length === 0) {
      continue
    }
    claimedGluedRows.add(row.id)
    for (const openIndex of matched) {
      const piece = openPieces[openIndex]
      if (!piece) {
        continue
      }
      const retiredState = entries[piece.index]!
      retiredState.retired = true
      // A glued delivery does not emit a separate exact row, so later identical sends need one fewer exact row.
      for (let later = piece.index + 1; later < entries.length; later += 1) {
        const candidate = entries[later]!
        if (!candidate.retired && candidate.matchKey === retiredState.matchKey) {
          candidate.gluedReduced += 1
        }
      }
    }
  }

  for (const state of entries) {
    if (
      !state.retired &&
      claimPathlessImageRow(pending[state.index]!, userRows, state.boundaryIndex, claimedImageRows)
    ) {
      state.retired = true
    }
  }
  return entries
}
