import { getTerminalQuickCommandBody, isTerminalAgentQuickCommand } from './terminal-quick-commands'
import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'
import type { TerminalQuickCommand } from './terminal-quick-command-types'
import { isWhitespaceCode } from '../../text/whitespace-code'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  composeQuickOpenText,
  NON_ASCII,
  type ComposedSearchQuery
} from '../../quick-open/quick-open-path-search'

type RankedCommand = {
  command: TerminalQuickCommand
  score: number
  index: number
}

const NO_MATCH = Number.POSITIVE_INFINITY
const TERMINAL_QUICK_COMMAND_SEARCH_QUERY_MAX_BYTES = 2 * 1024

function isTerminalQuickCommandSearchQueryTooLarge(
  query: string,
  maxBytes = TERMINAL_QUICK_COMMAND_SEARCH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function searchTerminalQuickCommands(
  commands: readonly TerminalQuickCommand[],
  rawQuery: string
): TerminalQuickCommand[] {
  if (isTerminalQuickCommandSearchQueryTooLarge(rawQuery)) {
    return []
  }

  const normalizedQuery = normalizeSearchText(rawQuery)
  if (!normalizedQuery) {
    return [...commands]
  }
  // Why: candidates fold with foldSearchText; derive the composed query from the same text so both sides agree.
  const query: ComposedSearchQuery = {
    lower: normalizedQuery,
    composed: NON_ASCII.test(normalizedQuery) ? composeQuickOpenText(normalizedQuery) : null
  }

  const matches: RankedCommand[] = []
  commands.forEach((command, index) => {
    const score = scoreQuickCommand(command, query)
    if (score !== NO_MATCH) {
      matches.push({ command, score, index })
    }
  })

  matches.sort((a, b) => a.score - b.score || a.index - b.index)
  return matches.map((match) => match.command)
}

function scoreQuickCommand(command: TerminalQuickCommand, query: ComposedSearchQuery): number {
  let score = scoreCandidate(query, command.label, 0)
  // A field cannot improve a score already at or below its base score.
  if (score > 200 && isTerminalAgentQuickCommand(command)) {
    score = Math.min(score, scoreCandidate(query, command.agent, 200))
  }
  if (score > 400) {
    const body = normalizedCommandBody(command)
    score = Math.min(
      score,
      scoreWithComposedFallback(query, body.plain, () => composedBody(body), 400)
    )
  }
  return score
}

type NormalizedBody = { plain: string; composed?: string }

// Why: prompt bodies can total megabytes; normalize each saved command once, not per keystroke.
const normalizedBodies = new WeakMap<TerminalQuickCommand, NormalizedBody>()

function normalizedCommandBody(command: TerminalQuickCommand): NormalizedBody {
  let normalized = normalizedBodies.get(command)
  if (normalized === undefined) {
    normalized = { plain: normalizeSearchText(getTerminalQuickCommandBody(command)) }
    normalizedBodies.set(command, normalized)
  }
  return normalized
}

function composedBody(body: NormalizedBody): string {
  body.composed ??= composeQuickOpenText(body.plain)
  return body.composed
}

function scoreCandidate(
  query: ComposedSearchQuery,
  rawCandidate: string,
  baseScore: number
): number {
  const candidate = normalizeSearchText(rawCandidate)
  return scoreWithComposedFallback(
    query,
    candidate,
    () => composeQuickOpenText(candidate),
    baseScore
  )
}

// Plain match first keeps 'cafe' hitting a decomposed 'café'; the NFC retry lets typed text
// find paths macOS stored decomposed (NFD).
function scoreWithComposedFallback(
  query: ComposedSearchQuery,
  candidate: string,
  composeCandidate: () => string,
  baseScore: number
): number {
  const score = scoreNormalizedCandidate(query.lower, candidate, baseScore)
  if (score !== NO_MATCH || query.composed === null) {
    return score
  }
  const composed = composeCandidate()
  // Already composed on both sides: the retry would repeat the plain miss.
  return composed === candidate && query.composed === query.lower
    ? NO_MATCH
    : scoreNormalizedCandidate(query.composed, composed, baseScore)
}

function scoreNormalizedCandidate(query: string, candidate: string, baseScore: number): number {
  if (!candidate) {
    return NO_MATCH
  }
  if (candidate === query) {
    return baseScore
  }
  if (candidate.startsWith(query)) {
    return baseScore + 50
  }
  const wordIndex = candidate.indexOf(` ${query}`)
  if (wordIndex !== -1) {
    return baseScore + 100 + wordIndex
  }
  const index = candidate.indexOf(query)
  if (index !== -1) {
    return baseScore + 200 + index
  }
  return NO_MATCH
}

function normalizeSearchText(value: string): string {
  let normalized = ''
  let pendingWhitespace = false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (isWhitespaceCode(code)) {
      pendingWhitespace = normalized.length > 0
      continue
    }
    if (pendingWhitespace) {
      normalized += ' '
      pendingWhitespace = false
    }
    normalized += value.charAt(index)
  }
  return foldSearchText(normalized)
}
