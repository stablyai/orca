import { skillInvocationTexts } from '../messages/native-chat-command-envelope'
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
  nativeChatPendingBoundaries,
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

type PendingReconcileEntry = {
  readonly index: number
  readonly contentKey: string
  readonly matchKey: string
  readonly baseOccurrence: number
  readonly pathPrefixes: readonly string[]
  readonly boundaryIndex: number | null
  exactSeen: number
  gluedReduced: number
  retired: boolean
  /** Transcript row that replaced this echo. Folded matches have separate occurrence rules. */
  matchedRowId?: string
  foldedMatchId?: string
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

// A folded send uses its row once and contributes no exact occurrence to later identical sends.
function claimFoldedSend(entries: PendingReconcileEntry[], index: number): void {
  const retired = entries[index]!
  retired.retired = true
  for (let later = index + 1; later < entries.length; later++) {
    const candidate = entries[later]!
    if (!candidate.retired && candidate.matchKey === retired.matchKey) {
      candidate.gluedReduced += 1
    }
  }
}

/** Normalize each candidate user row once and reconcile exact and glued sends in transcript order. */
export function reconcilePendingSends<T extends NativeChatPendingSend>(
  pending: readonly T[],
  messages: readonly NativeChatMessage[],
  claimedImageRows: Set<string>,
  claimedExactRows: Set<string>,
  claimedGluedRows: Set<string>,
  advancedOnly: boolean
): PendingReconcileEntry[] {
  const limit = advancedOnly
    ? messages.findLastIndex((message) => message.role !== 'user')
    : messages.length
  const boundaries = nativeChatPendingBoundaries(pending, messages)
  let start = limit
  const consumed = new Map<string, number>()
  const entries: PendingReconcileEntry[] = pending.map((entry, index) => {
    const boundaryIndex =
      typeof entry.afterMessageId === 'string'
        ? (boundaries.get(entry.afterMessageId) ?? null)
        : null
    // If any boundary is missing, retain the full timestamp and legacy matching paths.
    start = Math.min(start, boundaryIndex === null ? 0 : boundaryIndex + 1)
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
      boundaryIndex,
      exactSeen: 0,
      gluedReduced: 0,
      retired: false
    }
  })

  const claimants = entries.filter((state) => !pending[state.index]!.superseded)
  const userRows: PreparedUserRow[] = []
  for (let i = start; i < limit; i += 1) {
    const message = messages[i]!
    if (message.role === 'user') {
      userRows.push({
        id: message.id,
        message,
        messageIndex: i,
        normalizedText: normalizedNativeChatUserMessageText(message)
      })
    }
  }
  for (const row of userRows) {
    // A row already claimed by a glued match cannot satisfy any exact or glued send again.
    if (claimedGluedRows.has(row.id)) {
      continue
    }
    const skillKeys = skillInvocationTexts(row.message, row.normalizedText)?.map(
      (text) => `text:${text}`
    )
    let rejectedMatch: PendingReconcileEntry | undefined
    let claimedByExact = false
    let matchedWholeSend = false
    for (const state of claimants) {
      if (state.retired) {
        continue
      }
      const entry = pending[state.index]!
      if (!rowIsAfterBoundary(row, entry, state.boundaryIndex, false)) {
        continue
      }
      const matches = skillKeys
        ? skillKeys.includes(state.contentKey)
        : nativeChatUserMessageContentKeyFromText(
            row.message,
            row.normalizedText,
            entry.imagePaths,
            state.pathPrefixes
          ) === state.contentKey
      if (!matches) {
        continue
      }
      state.exactSeen += 1
      const needed = Math.max(1, state.baseOccurrence - state.gluedReduced)
      if (entry.delivery === 'rejected') {
        if (state.exactSeen >= needed) {
          rejectedMatch ??= state
        }
        continue
      }
      matchedWholeSend = true
      if (state.exactSeen >= needed) {
        state.matchedRowId = row.id
        if (skillKeys || state.gluedReduced > 0) {
          state.foldedMatchId = row.id
        }
        if (skillKeys) {
          // One Claude invocation can represent either spelling, never both.
          claimedGluedRows.add(row.id)
          claimFoldedSend(entries, state.index)
          break
        }
        state.retired = true
        claimedByExact = true
      }
    }
    // A prompt card can interrupt the write after Enter landed. Prefer a live duplicate if present.
    if (!matchedWholeSend && rejectedMatch && !claimedExactRows.has(row.id)) {
      rejectedMatch.matchedRowId = row.id
      rejectedMatch.retired = true
      if (skillKeys) {
        rejectedMatch.foldedMatchId = row.id
      }
      claimedGluedRows.add(row.id)
      continue
    }
    if (claimedByExact) {
      claimedExactRows.add(row.id)
      continue
    }
    if (!row.normalizedText || matchedWholeSend || claimedExactRows.has(row.id)) {
      continue
    }
    const openPieces: GluedPendingPiece[] = []
    for (const state of claimants) {
      if (state.retired) {
        continue
      }
      const entry = pending[state.index]!
      if (!rowIsAfterBoundary(row, entry, state.boundaryIndex, true)) {
        continue
      }
      state.piece ??= prepareGluedPendingPiece(
        state.index,
        entry.text,
        state.pathPrefixes,
        entry.delivery === 'rejected'
      )
      if (state.piece.text.length > 0 || state.piece.pathPrefixes.length > 0) {
        openPieces.push(state.piece)
      }
    }
    const text = row.normalizedText
    let matched: number[] = []
    if (openPieces.length > 1 || openPieces[0]?.continuation) {
      row.lines ??= normalizedNativeChatUserMessageLines(row.message)
      matched = pendingPiecesRepresentedByUserRow(openPieces, { text, lines: row.lines })
    }
    if (matched.length === 0) {
      // Text already in the terminal input lands in front of a send from outside the chat.
      const last = openPieces.findIndex(
        (piece) =>
          pending[piece.index]!.outsideChat && piece.text && text.endsWith(` ${piece.text}`)
      )
      matched = last === -1 ? [] : [last]
    }
    if (matched.length === 0) {
      continue
    }
    claimedGluedRows.add(row.id)
    for (const openIndex of matched) {
      const piece = openPieces[openIndex]
      if (!piece) {
        continue
      }
      entries[piece.index]!.matchedRowId = row.id
      // A rejected write already reduced its later duplicates when the failure arrived.
      if (pending[piece.index]!.delivery === 'rejected') {
        entries[piece.index]!.retired = true
      } else {
        claimFoldedSend(entries, piece.index)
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
