import { nativeChatContinuationSendText } from './native-chat-continuation-send'
import {
  normalizeNativeChatUserLines,
  normalizeNativeChatUserText
} from '../images/native-chat-image-transcript-markers'

export type TextNeedle = {
  readonly needle: string
  readonly opens: boolean
  readonly requireBoundaryAfter: boolean
  readonly suppressIfPrefix?: string
}

export type GluedPendingPiece = {
  readonly index: number
  readonly rejected: boolean
  readonly text: string
  readonly literal: string
  readonly lines: readonly string[]
  readonly literalLines: readonly string[]
  readonly continuation: boolean
  readonly pathPrefixes: readonly string[]
  readonly signature: string
  readonly hash: number
  readonly lineSignature: string
  readonly lineHash: number
  readonly firstLines: readonly string[]
  readonly needles: readonly TextNeedle[]
}

export type MatchStep = {
  readonly index: number
  readonly signature: string
  readonly hash: number
  readonly count: number
  readonly rejected: number
  readonly continued: boolean
  readonly prev: MatchStep | null
}

export type MatchState = {
  readonly step: MatchStep | null
  readonly ambiguous: boolean
}

export type GluedMatchOutcome =
  | { kind: 'complete'; indices: number[]; continued: boolean }
  | { kind: 'continuation'; indices: number[] }
  | { kind: 'ambiguous' }
  | { kind: 'none' }

export const EMPTY_MATCH_STATE: MatchState = { step: null, ambiguous: false }

function fnv1a(value: string): number {
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  }
  return hash >>> 0
}

export function collectMatchStepIndices(step: MatchStep | null): number[] {
  const reversed: number[] = []
  for (let current = step; current; current = current.prev) {
    reversed.push(current.index)
  }
  return reversed.toReversed()
}

function sameSignature(a: MatchStep | null, b: MatchStep | null): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.count !== b.count || a.hash !== b.hash) {
    return false
  }
  for (
    let left: MatchStep | null = a, right: MatchStep | null = b;
    left && right;
    left = left.prev, right = right.prev
  ) {
    if (left.signature !== right.signature) {
      return false
    }
  }
  return true
}

export function mergeMatchState(
  existing: MatchState | undefined,
  incoming: MatchState
): MatchState {
  if (!existing) {
    return incoming
  }
  if (existing.ambiguous || incoming.ambiguous || !sameSignature(existing.step, incoming.step)) {
    return { step: existing.step, ambiguous: true }
  }
  // A prompt can reject a write just as it lands. Prefer a live duplicate, then the earliest.
  if (existing.step && incoming.step && existing.step.rejected !== incoming.step.rejected) {
    return existing.step.rejected < incoming.step.rejected ? existing : incoming
  }
  const left = collectMatchStepIndices(existing.step)
  const right = collectMatchStepIndices(incoming.step)
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    if (left[i] !== right[i]) {
      return left[i]! < right[i]! ? existing : incoming
    }
  }
  return left.length <= right.length ? existing : incoming
}

export function extendMatchState(
  state: MatchState,
  index: number,
  piece: GluedPendingPiece,
  consumedContinuation = false,
  byLines = false
): MatchState {
  const prev = state.step
  const signature = byLines ? piece.lineSignature : piece.signature
  const pieceHash = byLines ? piece.lineHash : piece.hash
  const hash = (Math.imul(prev?.hash ?? 2166136261, 16777619) ^ pieceHash) >>> 0
  return {
    step: {
      index,
      signature,
      hash,
      count: (prev?.count ?? 0) + 1,
      rejected: (prev?.rejected ?? 0) + Number(piece.rejected),
      continued: Boolean(prev?.continued || consumedContinuation),
      prev
    },
    ambiguous: state.ambiguous
  }
}

export function pickGluedMatchResult(
  endState: MatchState | undefined,
  openedByEnd: ReadonlyMap<number, MatchState>
): GluedMatchOutcome {
  if (endState) {
    if (endState.ambiguous) {
      return { kind: 'ambiguous' }
    }
    if ((endState.step?.count ?? 0) > 1) {
      return {
        kind: 'complete',
        indices: collectMatchStepIndices(endState.step),
        continued: endState.step?.continued ?? false
      }
    }
  }
  let bestEnd = -1
  let bestOpened: MatchState | undefined
  for (const [end, state] of openedByEnd) {
    if (end > bestEnd) {
      bestEnd = end
      bestOpened = state
    }
  }
  if (!bestOpened) {
    return { kind: 'none' }
  }
  return bestOpened.ambiguous
    ? { kind: 'ambiguous' }
    : { kind: 'continuation', indices: collectMatchStepIndices(bestOpened.step) }
}

function buildFirstLines(
  text: string,
  literal: string,
  lines: readonly string[],
  literalLines: readonly string[],
  continuation: boolean,
  pathPrefixes: readonly string[]
): string[] {
  const candidates = new Set<string>()
  const addFor = (source: readonly string[], collapsed: string) => {
    const first = source[0]
    if (!first) {
      return
    }
    candidates.add(first)
    for (const prefix of pathPrefixes) {
      candidates.add(`${prefix} ${first}`)
      candidates.add(prefix)
    }
    // A multiline send whose TUI collapsed its internal breaks may appear as one line in a merged row.
    if (source.length > 1 && collapsed) {
      candidates.add(collapsed)
      for (const prefix of pathPrefixes) {
        candidates.add(`${prefix} ${collapsed}`)
      }
    }
  }
  if (continuation) {
    addFor(literalLines, literal)
    addFor(lines, text)
  } else if (lines.length > 0) {
    addFor(lines, text)
  } else {
    pathPrefixes.forEach((prefix) => candidates.add(prefix))
  }
  return [...candidates]
}

function buildTextNeedles(
  text: string,
  literal: string,
  continuation: boolean,
  pathPrefixes: readonly string[]
): TextNeedle[] {
  const needles: TextNeedle[] = []
  if (continuation) {
    if (literal) {
      needles.push({ needle: literal, opens: false, requireBoundaryAfter: false })
    }
    if (text) {
      needles.push({
        needle: text,
        opens: true,
        requireBoundaryAfter: false,
        suppressIfPrefix: literal
      })
    }
    for (const prefix of pathPrefixes) {
      const literalWithPrefix = `${prefix} ${literal}`
      needles.push({ needle: literalWithPrefix, opens: false, requireBoundaryAfter: false })
      if (text) {
        needles.push({
          needle: `${prefix} ${text}`,
          opens: true,
          requireBoundaryAfter: false,
          suppressIfPrefix: literalWithPrefix
        })
      }
    }
    return needles
  }
  if (text) {
    needles.push({ needle: text, opens: false, requireBoundaryAfter: false })
    for (const prefix of pathPrefixes) {
      needles.push({ needle: `${prefix} ${text}`, opens: false, requireBoundaryAfter: false })
    }
    return needles
  }
  return pathPrefixes.map((prefix) => ({
    needle: prefix,
    opens: false,
    requireBoundaryAfter: true
  }))
}

export function pieceStartsText(piece: GluedPendingPiece, userText: string): boolean {
  return piece.needles.some((spec) => userText.startsWith(spec.needle))
}

export function pieceEndsText(piece: GluedPendingPiece, userText: string): boolean {
  if (piece.text && userText.endsWith(piece.text)) {
    return true
  }
  if (piece.continuation && piece.literal && userText.endsWith(piece.literal)) {
    return true
  }
  return !piece.text && piece.pathPrefixes.some((prefix) => userText.endsWith(prefix))
}

export function pieceEndsRowLines(piece: GluedPendingPiece, lastLine: string): boolean {
  if (piece.lines.length === 1) {
    return piece.firstLines.includes(lastLine)
  }
  if (piece.lines.length > 1) {
    return (
      piece.lines.at(-1) === lastLine ||
      piece.firstLines.includes(lastLine) ||
      (piece.continuation && piece.literalLines.at(-1) === lastLine)
    )
  }
  return piece.pathPrefixes.includes(lastLine)
}

export function prepareGluedPendingPiece(
  index: number,
  rawText: string,
  pathPrefixes: readonly string[],
  rejected = false
): GluedPendingPiece {
  const continuation = nativeChatContinuationSendText(rawText)
  const literal = normalizeNativeChatUserText(rawText)
  const text = continuation ?? literal
  const literalLines = normalizeNativeChatUserLines(rawText)
  const lines =
    continuation !== null ? normalizeNativeChatUserLines(rawText.slice(0, -1)) : literalLines
  const isContinuation = continuation !== null
  const prefixKey = pathPrefixes.join('\x1e')
  const signature = `${isContinuation ? literal : text}\x1f${prefixKey}`
  const lineSignature = `${(isContinuation ? literalLines : lines).join('\n')}\x1f${prefixKey}`
  return {
    index,
    rejected,
    text,
    literal,
    lines,
    literalLines,
    continuation: isContinuation,
    pathPrefixes,
    signature,
    hash: fnv1a(signature),
    lineSignature,
    lineHash: fnv1a(lineSignature),
    firstLines: buildFirstLines(text, literal, lines, literalLines, isContinuation, pathPrefixes),
    needles: buildTextNeedles(text, literal, isContinuation, pathPrefixes)
  }
}
