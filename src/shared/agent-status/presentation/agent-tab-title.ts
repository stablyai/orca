import { getAgentPromptLabel } from './agent-row-primary-text'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { foldWhitespace } from '../../text/whitespace-folding'

export const GENERATED_TAB_TITLE_MAX_LENGTH = 40
export const GENERATED_TAB_TITLE_SOURCE_SCAN_LIMIT = 512

export const LEADING_CLAUSE_PUNCT_RE = /^[\s.!?;,\u3002\uFF61\uFF01\uFF1F\uFF1B]+/u
// A dot before a lowercase letter, digit or path slash belongs to a file name or version.
const CLAUSE_SPLIT_RE =
  /\.(?![\p{Ll}\p{N}]|\.?[/\\])|[!?;\u3002\uFF61\uFF01\uFF1F\uFF1B\n\r\u2028\u2029]/u
// The lookahead keeps versions such as "1.2.3" and "3.X" from counting as list markers.
const LIST_MARKER_SOURCE = String.raw`(\d{1,2})([.)\uFF0E\uFF09\u3001])(?=\s|\p{Lo}|\p{Lu}\p{Ll})`
const LEADING_LIST_MARKER_RE = new RegExp(`^${LIST_MARKER_SOURCE}`, 'u')
const LIST_MARKER_RE = new RegExp(String.raw`(?<!\S)${LIST_MARKER_SOURCE}`, 'gu')
// Outside these scripts quote marks often touch words, so an apostrophe there counts as a quote mark.
const WORD_LETTER_SOURCE = String.raw`[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]`
// Keeps the apostrophe in "don't" and "l'app"; other punctuation and stray marks become spaces.
const TITLE_SCRUB_RE = new RegExp(
  String.raw`\.(?![\p{Ll}\p{N}])|[^\p{L}\p{M}\p{N}\s.](?<!(?:${WORD_LETTER_SOURCE}|\p{N})\p{M}*['\u2019](?=${WORD_LETTER_SOURCE}))\p{M}*|(?:^|\s)\p{M}+`,
  'gu'
)

const LEADING_FILLER_PATTERNS: RegExp[] = [
  /^(?:can|could|would)\s+you(?:\s+please)?\s+/i,
  /^please(?:\s+|$)/i,
  /^i\s+(?:want|need)\s+(?:you\s+)?to\s+/i,
  /^help\s+me(?:\s+to)?\s+/i,
  /^help\s+/i,
  /^let['\u2019]?s\s+/i,
  /^we\s+need\s+to\s+/i,
  /^need\s+to\s+/i
]

function capitalizeFirstLetter(value: string): string {
  return value.replace(/\p{L}/u, (letter) => letter.toLocaleUpperCase())
}

function truncateAtWordBoundary(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value
  }
  const rawSlice = sliceAtCodeUnitLimit(value, maxLength)
  const sliced = rawSlice.trim()
  if (sliced.length < rawSlice.length || value[rawSlice.length] === ' ') {
    return sliced
  }
  const lastSpace = sliced.lastIndexOf(' ')
  if (lastSpace >= Math.floor(maxLength * 0.55)) {
    return sliced.slice(0, lastSpace).trim()
  }
  return sliced.replace(/[.'\u2019\s]+$/u, '')
}

/** Puts each item of a list that opens the prompt on its own line, without its number. */
export function splitNumberedListItems(text: string): string {
  const leadingMarker = LEADING_LIST_MARKER_RE.exec(text)
  if (!leadingMarker || !/\p{L}/u.test(text)) {
    return text
  }
  // Status prompts arrive with line breaks folded to spaces, so only the number sequence shows where items start.
  let nextNumber = Number(leadingMarker[1])
  return text.replace(LIST_MARKER_RE, (marker, number: string, delimiter: string) => {
    if (Number(number) !== nextNumber || delimiter !== leadingMarker[2]) {
      return marker
    }
    nextNumber += 1
    return '\n'
  })
}

export function deriveGeneratedTabTitle(prompt: string): string | null {
  // Bound renderer title cleanup before scanning paste-sized prompts.
  const promptPreview = sliceAtCodeUnitLimit(prompt, GENERATED_TAB_TITLE_SOURCE_SCAN_LIMIT)
  const firstClause = splitNumberedListItems(getAgentPromptLabel(promptPreview))
    // Strip URLs before punctuation: underscores in /merge_requests would leak fragments. Avoid a word boundary so _https://…_ also matches.
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[`*_~#>[\]{}()]/g, ' ')
    // Leading URLs, blank lines, or sentence marks would otherwise leave the first clause empty.
    .replace(LEADING_CLAUSE_PUNCT_RE, '')
    // A '-' separates only when it does not join a word, so 'feature-flags' keeps its prefix.
    .replace(/^(?:issue|task|bug|feature|pr)\s*(?:#?\d+)?\s*(?::|\s-|-\s)\s*/i, '')
    .replace(LEADING_CLAUSE_PUNCT_RE, '')
    .split(CLAUSE_SPLIT_RE)[0]
    ?.trim()

  if (!firstClause) {
    return null
  }

  let candidate = firstClause
  for (let i = 0; i < 3; i += 1) {
    const before = candidate
    for (const pattern of LEADING_FILLER_PATTERNS) {
      candidate = candidate.replace(pattern, '')
    }
    candidate = candidate.trim()
    if (candidate === before.trim()) {
      break
    }
  }

  candidate = foldWhitespace(candidate.replace(TITLE_SCRUB_RE, ' '))

  if (!candidate) {
    return null
  }

  return truncateAtWordBoundary(capitalizeFirstLetter(candidate), GENERATED_TAB_TITLE_MAX_LENGTH)
}
