import {
  EMPTY_MATCH_STATE,
  extendMatchState,
  mergeMatchState,
  pickGluedMatchResult,
  pieceEndsRowLines,
  pieceEndsText,
  pieceStartsText,
  type GluedMatchOutcome,
  type GluedPendingPiece,
  type MatchState,
  type TextNeedle
} from './native-chat-glued-pending-state'

export { prepareGluedPendingPiece, type GluedPendingPiece } from './native-chat-glued-pending-state'

type Transition = { readonly end: number; readonly state: MatchState; readonly opens: boolean }

function linesMatchAt(
  rowLines: readonly string[],
  start: number,
  expected: readonly string[]
): boolean {
  if (start + expected.length > rowLines.length) {
    return false
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (rowLines[start + i] !== expected[i]) {
      return false
    }
  }
  return true
}

function collectPieceLineTransitions(
  piece: GluedPendingPiece,
  index: number,
  state: MatchState,
  rowLines: readonly string[],
  at: number,
  out: Transition[]
): void {
  const push = (end: number, opens: boolean) => {
    out.push({ end, state: extendMatchState(state, index, piece, opens), opens })
  }
  const tryLines = (lines: readonly string[], collapsed: string, opens: boolean): boolean => {
    if (lines.length === 0) {
      return false
    }
    let matched = false
    if (linesMatchAt(rowLines, at, lines)) {
      push(at + lines.length, opens)
      matched = true
    }
    const tryCollapsed = lines.length > 1 && collapsed.length > 0
    if (tryCollapsed && rowLines[at] === collapsed) {
      push(at + 1, opens)
      matched = true
    }
    for (const prefix of piece.pathPrefixes) {
      if (
        rowLines[at] === `${prefix} ${lines[0]}` &&
        linesMatchAt(rowLines, at + 1, lines.slice(1))
      ) {
        push(at + lines.length, opens)
        matched = true
      }
      if (tryCollapsed && rowLines[at] === `${prefix} ${collapsed}`) {
        push(at + 1, opens)
        matched = true
      }
      if (rowLines[at] === prefix && linesMatchAt(rowLines, at + 1, lines)) {
        push(at + 1 + lines.length, opens)
        matched = true
      }
      if (tryCollapsed && rowLines[at] === prefix && rowLines[at + 1] === collapsed) {
        push(at + 2, opens)
        matched = true
      }
    }
    return matched
  }
  if (piece.continuation) {
    if (!tryLines(piece.literalLines, piece.literal, false)) {
      tryLines(piece.lines, piece.text, true)
    }
  } else if (piece.lines.length > 0) {
    tryLines(piece.lines, piece.text, false)
  } else {
    for (const prefix of piece.pathPrefixes) {
      if (rowLines[at] === prefix) {
        push(at + 1, false)
      }
    }
  }
}

/** Prefer exact newline boundaries so merged Claude rows never split mid-line across unrelated sends. */
function matchPendingPiecesByLines(
  pieces: readonly GluedPendingPiece[],
  rowLines: readonly string[]
): GluedMatchOutcome {
  const firstRowLine = rowLines[0]!
  const lastRowLine = rowLines.at(-1)!
  let hasStart = false
  let hasEnd = false
  for (const piece of pieces) {
    if (!hasStart && piece.firstLines.includes(firstRowLine)) {
      hasStart = true
    }
    if (!hasEnd && (piece.continuation || pieceEndsRowLines(piece, lastRowLine))) {
      hasEnd = true
    }
    if (hasStart && hasEnd) {
      break
    }
  }
  if (!hasStart || !hasEnd) {
    return { kind: 'none' }
  }
  const states = new Map<number, MatchState>([[0, EMPTY_MATCH_STATE]])
  const cursorsByLine = new Map<string, Set<number>>([[firstRowLine, new Set([0])]])
  const openedByEnd = new Map<number, MatchState>()

  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!
    let transitions: Transition[] | undefined
    let seenCursors: Set<number> | undefined
    for (const firstLine of piece.firstLines) {
      const bucket = cursorsByLine.get(firstLine)
      if (!bucket) {
        continue
      }
      for (const cursor of bucket) {
        if (piece.firstLines.length > 1) {
          seenCursors ??= new Set()
          if (seenCursors.has(cursor)) {
            continue
          }
          seenCursors.add(cursor)
        }
        const state = states.get(cursor)
        if (!state) {
          continue
        }
        transitions ??= []
        collectPieceLineTransitions(piece, index, state, rowLines, cursor, transitions)
      }
    }
    if (!transitions) {
      continue
    }
    for (const { end, state, opens } of transitions) {
      const existed = states.has(end)
      states.set(end, mergeMatchState(states.get(end), state))
      if (!existed) {
        const nextLine = rowLines[end]
        if (nextLine !== undefined) {
          let bucket = cursorsByLine.get(nextLine)
          if (!bucket) {
            bucket = new Set()
            cursorsByLine.set(nextLine, bucket)
          }
          bucket.add(end)
        }
      }
      if (opens) {
        openedByEnd.set(end, mergeMatchState(openedByEnd.get(end), state))
      }
    }
  }
  return pickGluedMatchResult(states.get(rowLines.length), openedByEnd)
}

function appendTextTransition(
  transitions: Transition[],
  userText: string,
  piece: GluedPendingPiece,
  index: number,
  spec: TextNeedle,
  at: number,
  state: MatchState
): void {
  if (spec.suppressIfPrefix && userText.startsWith(spec.suppressIfPrefix, at)) {
    return
  }
  const end = at + spec.needle.length
  if (spec.requireBoundaryAfter && end < userText.length && userText[end] !== ' ') {
    return
  }
  const opens = spec.opens && (end === userText.length || userText[end] === ' ')
  transitions.push({ end, state: extendMatchState(state, index, piece, spec.opens), opens })
}

/** Fallback for single-line / space-glued rows and continuations; rejects ambiguous decompositions. */
function matchPendingPiecesByText(
  pieces: readonly GluedPendingPiece[],
  userText: string
): GluedMatchOutcome {
  let hasStart = false
  let hasEnd = false
  for (const piece of pieces) {
    if (!hasStart && pieceStartsText(piece, userText)) {
      hasStart = true
    }
    if (!hasEnd && (piece.continuation || pieceEndsText(piece, userText))) {
      hasEnd = true
    }
    if (hasStart && hasEnd) {
      break
    }
  }
  if (!hasStart || !hasEnd) {
    return { kind: 'none' }
  }
  const states = new Map<number, MatchState>([[0, EMPTY_MATCH_STATE]])
  const openedByEnd = new Map<number, MatchState>()

  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!
    let transitions: Transition[] | undefined
    for (const spec of piece.needles) {
      if (states.size === 1) {
        if (userText.startsWith(spec.needle, 0)) {
          transitions ??= []
          appendTextTransition(transitions, userText, piece, index, spec, 0, EMPTY_MATCH_STATE)
        }
      } else if (states.size <= 4) {
        for (const [cursor, state] of states) {
          const at = cursor > 0 && userText[cursor] === ' ' ? cursor + 1 : cursor
          if (userText.startsWith(spec.needle, at)) {
            transitions ??= []
            appendTextTransition(transitions, userText, piece, index, spec, at, state)
          }
        }
      } else {
        for (
          let pos = userText.indexOf(spec.needle, 0);
          pos !== -1;
          pos = userText.indexOf(spec.needle, pos + 1)
        ) {
          const direct = states.get(pos)
          if (direct) {
            transitions ??= []
            appendTextTransition(transitions, userText, piece, index, spec, pos, direct)
          }
          if (pos > 1 && userText[pos - 1] === ' ') {
            const spaced = states.get(pos - 1)
            if (spaced) {
              transitions ??= []
              appendTextTransition(transitions, userText, piece, index, spec, pos, spaced)
            }
          }
        }
      }
    }
    if (!transitions) {
      continue
    }
    for (const { end, state, opens } of transitions) {
      states.set(end, mergeMatchState(states.get(end), state))
      if (opens) {
        openedByEnd.set(end, mergeMatchState(openedByEnd.get(end), state))
      }
    }
  }
  return pickGluedMatchResult(states.get(userText.length), openedByEnd)
}

/** Pieces the row carries, in send order; skipped ones stay open, ambiguous splits retire nothing. */
export function pendingPiecesRepresentedByUserRow(
  pieces: readonly GluedPendingPiece[],
  row: { text: string; lines?: readonly string[] }
): number[] {
  if (row.lines && row.lines.length >= 2) {
    const byLines = matchPendingPiecesByLines(pieces, row.lines)
    if (byLines.kind === 'complete') {
      return byLines.indices
    }
    if (byLines.kind === 'ambiguous') {
      return []
    }
    // Preserve newline boundaries for ordinary rows; only continuations can finish mid-line.
    if (!pieces.some((piece) => piece.continuation)) {
      return []
    }
    const byText = matchPendingPiecesByText(pieces, row.text)
    if (byText.kind === 'ambiguous') {
      return []
    }
    if (byText.kind === 'complete' && byText.continued) {
      return byText.indices
    }
    if (byLines.kind === 'continuation') {
      return byLines.indices
    }
    return byText.kind === 'continuation' ? byText.indices : []
  }
  const byText = matchPendingPiecesByText(pieces, row.text)
  return byText.kind === 'complete' || byText.kind === 'continuation' ? byText.indices : []
}
