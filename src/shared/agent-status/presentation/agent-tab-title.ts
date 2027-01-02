import { getAgentPromptLabel } from './agent-row-primary-text'
import {
  sliceAtCodeUnitLimit,
  sliceAtGraphemeCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'
import { foldWhitespace } from '../../text/whitespace-folding'

export const GENERATED_TAB_TITLE_MAX_LENGTH = 40
export const GENERATED_TAB_TITLE_SOURCE_SCAN_LIMIT = 512

// Keeps the dot of a leading ".NET".
export const LEADING_CLAUSE_PUNCT_RE =
  /^(?:(?!\.(?:NET|Net)(?!\p{L}))[\s.!?;,\u3002\uFF61\uFF01\uFF1F\uFF1B])+/u
// The dots in ".NET", "ASP.NET" and "System.Text"; "login.Then" is a sentence end without its space.
const NAME_DOT_SOURCE = String.raw`(?<!\.)\.(?=(?:NET|Net)(?!\p{L}))|\.(?=\p{Lu})(?<=(?<![\p{LC}\p{N}])\p{Lu}[\p{LC}\p{N}]*\.)`
// The last dot of "e.g.", "vs." or "Dr." does not end the sentence, nor does "U.S. pricing" or "No. 5".
export const NOT_AFTER_ABBREVIATION_SOURCE = String.raw`(?<!(?<![\p{L}\p{N}.])(?:[Ee]\.g|[Ii]\.e|[Vv]s|Dr|Mrs?|Ms|Prof|U\.S(?=\.\s+\p{Ll})|No(?=\.\s+\p{N})))`
// A dot before a lowercase letter, digit or path slash belongs to a file name or version.
const CLAUSE_SPLIT_RE = new RegExp(
  String.raw`(?!${NAME_DOT_SOURCE})${NOT_AFTER_ABBREVIATION_SOURCE}\.(?![\p{Ll}\p{N}]|\.?[/\\])|[!?;\u3002\uFF61\uFF01\uFF1F\uFF1B\n\r\u2028\u2029]`,
  'u'
)
// The "#" in "C#" and each "+" in "C++", but not the "#" in "bug#12".
const NAME_SHARP_SOURCE = String.raw`(?<=(?<![\p{LC}\p{N}])[A-Za-z])#(?!\p{LC})`
const NAME_PLUS_SOURCE = String.raw`(?<=\p{LC})\+(?=\+(?![+\p{LC}]))|(?<=\p{LC}\+)\+(?![+\p{LC}])`
const MARKUP_RE = new RegExp(String.raw`(?!${NAME_SHARP_SOURCE})[\x60*_~#>[\]{}()]`, 'gu')
// Outside these scripts quote marks often touch words, so an apostrophe there counts as a quote mark.
const WORD_LETTER_SOURCE = String.raw`[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]`
// Keeps the apostrophe in "don't" and "l'app"; other punctuation and stray marks become spaces.
const TITLE_SCRUB_RE = new RegExp(
  String.raw`(?!${NAME_DOT_SOURCE}|${NAME_SHARP_SOURCE}|${NAME_PLUS_SOURCE})(?:\.(?![\p{Ll}\p{N}])|[^\p{L}\p{M}\p{N}\s.](?<!(?:${WORD_LETTER_SOURCE}|\p{N})\p{M}*['\u2019](?=${WORD_LETTER_SOURCE}))\p{M}*)|(?:^|\s)\p{M}+`,
  'gu'
)

// Marks a list number ("1. ", "1) ", "1\u3001"), not a version or file name such as "1.5" or "1.md".
const LIST_NUMBER_END_SOURCE = String.raw`(?:\.(?![\p{Ll}\p{N}/\\])|[)\u3001])\s*`
// A bare "1." has no item to name.
const LEADING_LIST_NUMBER_RE = new RegExp(
  String.raw`^\s*(\d{1,2})(?=(.).)${LIST_NUMBER_END_SOURCE}`,
  'su'
)
// "1.MD" and "3.X" are a file name and a version, but "1.UI" can open a list.
const DOTTED_CAPS_SOURCE = String.raw`\.\p{Lu}+(?!\p{L})`
const LEADING_DOTTED_CAPS_RE = new RegExp(String.raw`^\s*\d{1,2}${DOTTED_CAPS_SOURCE}`, 'u')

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
  const rawSlice = sliceAtGraphemeCodeUnitLimit(value, maxLength)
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

/** The first non-empty item's text when a prompt opens with a numbered list, otherwise the prompt unchanged. */
export function firstNumberedItemText(prompt: string): string {
  const marker = LEADING_LIST_NUMBER_RE.exec(prompt)
  if (!marker) {
    return prompt
  }
  const item = prompt.slice(marker[0].length)
  // Status previews fold newlines to spaces, so only the next number shows where the item ends.
  const nextNumber = String.raw`(?:^|\s)0?${Number(marker[1]) + 1}(?=[${marker[2]}])`
  if (
    LEADING_DOTTED_CAPS_RE.test(prompt) &&
    !new RegExp(`${nextNumber}(?!${DOTTED_CAPS_SOURCE})${LIST_NUMBER_END_SOURCE}`, 'u').test(item)
  ) {
    return prompt
  }
  const next = new RegExp(`${nextNumber}${LIST_NUMBER_END_SOURCE}`, 'u')
  return item.split(next)[0].trim() || firstNumberedItemText(item)
}

export function deriveGeneratedTabTitle(prompt: string): string | null {
  // Bound renderer title cleanup before scanning paste-sized prompts.
  const promptPreview = sliceAtCodeUnitLimit(prompt, GENERATED_TAB_TITLE_SOURCE_SCAN_LIMIT)
  // Strip URLs before punctuation: underscores in /merge_requests would leak fragments. Avoid a word boundary so _https://…_ also matches.
  const label = getAgentPromptLabel(promptPreview).replace(/https?:\/\/\S+/gi, ' ')
  const firstClause = firstNumberedItemText(label)
    .replace(MARKUP_RE, ' ')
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
