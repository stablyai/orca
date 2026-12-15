// Plain text an agent sent to the Inbox: whether it has any Markdown structure, and how the Inbox draws it
// when it has none. Display only; the stored text never changes.

/** Plain text longer than this reads as a wall in the Inbox's narrow pane. */
export const INBOX_PLAIN_TEXT_LONG = 160

export const INBOX_FORMAT_HINT =
  "Hint: open with one bold line, then short '- ' bullets; the Inbox reads in a narrow pane."

const STRUCTURE = [
  /^\s*(?:[-*+]|\d+[.)])\s/m, // list item
  /^\s{0,3}#{1,6}\s/m, // ATX heading
  /^\s{0,3}(?:=+|-{2,})\s*$/m, // setext underline or rule
  /^\s{0,3}>/m, // quote
  /\*\*\S(?:.*?\S)?\*\*|__\S(?:.*?\S)?__/, // bold
  /`[^`\n]+`|^\s{0,3}(?:```|~~~)/m, // code
  /\[[^\]\n]+\]\([^)\s]+\)|<https?:\/\/[^>\s]+>/, // link
  /\r?\n[ \t]*\r?\n/ // paragraphs
]

export function hasMarkdownStructure(text: string): boolean {
  return STRUCTURE.some((pattern) => pattern.test(text))
}

/** Whether a send should carry the formatting hint: long, and plain. */
export function needsInboxFormatHint(text: string | undefined): boolean {
  return (
    text !== undefined && text.trim().length > INBOX_PLAIN_TEXT_LONG && !hasMarkdownStructure(text)
  )
}

// A sentence may end at a run of . ! ? … (and any closing quote); it does when whitespace and then an uppercase
// letter or digit follow, which is checked once per run so a long run of punctuation costs a single pass.
const END_RUN = /[.!?…]+["'»”)\]]*/gu
const NEXT_SENTENCE = /\s+["'«“(]?[\p{Lu}\p{Nd}]/uy
// Abbreviations whose dot ends no sentence; the longest, with its dot and the character before it, is 5 long.
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|т\.е|т\.к|т\.д|т\.п)\.$/iu
const ABBREVIATION_WINDOW = 5

function sentences(text: string): string[] {
  const found: string[] = []
  let start = 0
  for (const match of text.matchAll(END_RUN)) {
    const end = match.index + match[0].length
    NEXT_SENTENCE.lastIndex = end
    if (
      NEXT_SENTENCE.test(text) &&
      !ABBREVIATION.test(text.slice(Math.max(start, end - ABBREVIATION_WINDOW), end))
    ) {
      found.push(text.slice(start, end).trim())
      start = end
    }
  }
  found.push(text.slice(start).trim())
  return found.filter(Boolean)
}

// A line that opens with "2. " would draw as a list of its own.
const literal = (line: string): string => line.replace(/^(\d+)([.)])(\s)/, '$1\\$2$3')
const bullet = (line: string): string => `- ${literal(line)}`

// The lead stays regular: every card already shows a bold title above it.
function leadWithBullets([lead, ...rest]: string[]): string {
  return [literal(lead), '', ...rest.map(bullet)].join('\n')
}

/**
 * The text as the Inbox draws it. Plain text of several lines: the first line a paragraph, the rest
 * bullets. One long plain paragraph: its first sentence, then the rest as bullets. Anything else as it is.
 */
export function inboxDisplayText(text: string): string {
  if (hasMarkdownStructure(text)) {
    return text
  }
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length > 1) {
    return leadWithBullets(lines)
  }
  if (lines.length === 1 && lines[0]!.length > INBOX_PLAIN_TEXT_LONG) {
    const parts = sentences(lines[0]!)
    return parts.length > 1 ? leadWithBullets(parts) : text
  }
  return text
}
