// How an agent's plain text is drawn when it has no Markdown structure. Display only; the stored text never changes.

/** Plain text longer than this reads as a wall in a narrow list. */
const PLAIN_TEXT_LONG = 160

// Each pattern gives up near where it started, so unclosed marks repeated through a long text stay cheap.
const STRUCTURE = [
  /^[ \t]*(?:[-*+]|\d+[.)])\s/m, // list item
  /^\s{0,3}#{1,6}\s/m, // ATX heading
  /^\s{0,3}(?:=+|-{2,})\s*$/m, // setext underline or rule
  /^\s{0,3}>/m, // quote
  /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$|^ {0,3}\|[ \t]*:?-+:?[ \t]*\|[ \t]*$/m, // table delimiter row
  /`[^`\n]+`|^\s{0,3}(?:```|~~~)/m, // code
  /<https?:\/\/[^<>\s]+>/, // autolink
  /\r?\n[ \t]*\r?\n/, // paragraphs
  /^(?:[ \t]*\r?\n)*(?: {4}| {0,3}\t)[ \t]*\S/ // opening indented code; later ones follow a blank line, which paragraphs catch
]

const BOLD_OPEN = { '**': /\*\*\S/g, __: /__\S/g }
const BOLD_CLOSE = { '**': /\S\*\*/g, __: /\S__/g }

// A span of any length on one line. Only a line's first opening mark is tried, as a later one closes no sooner,
// and the next close found is kept while it still lies ahead, so the text is read about once.
function hasBold(text: string, mark: '**' | '__'): boolean {
  const open = BOLD_OPEN[mark]
  const close = BOLD_CLOSE[mark]
  open.lastIndex = 0
  let closeAt = -1
  for (let found = open.exec(text); found; found = open.exec(text)) {
    const start = found.index + 2
    if (closeAt < start) {
      close.lastIndex = start
      const closed = close.exec(text)
      if (!closed) {
        return false
      }
      closeAt = closed.index
    }
    const lineEnd = text.indexOf('\n', found.index)
    if (lineEnd === -1 || closeAt + 3 <= lineEnd) {
      return true
    }
    open.lastIndex = lineEnd + 1
  }
  return false
}

const LINK_LABEL = /\[[^[\]\n]+\]\(/g
const LINK_URL_END = /[)\s]/g

// [label](url) with a URL of any length. Labels hold no bracket, so their scans never overlap; a URL ends at the
// first ")" or space, which later candidates that start before it share, so it is searched for once.
function hasLink(text: string): boolean {
  LINK_LABEL.lastIndex = 0
  let urlEnd = -1
  for (let label = LINK_LABEL.exec(text); label; label = LINK_LABEL.exec(text)) {
    const urlStart = label.index + label[0].length
    if (urlEnd < urlStart) {
      LINK_URL_END.lastIndex = urlStart
      const end = LINK_URL_END.exec(text)
      if (!end) {
        return false
      }
      urlEnd = end.index
    }
    if (urlEnd > urlStart && text[urlEnd] === ')') {
      return true
    }
    LINK_LABEL.lastIndex = label.index + 1
  }
  return false
}

function hasMarkdownStructure(text: string): boolean {
  return (
    STRUCTURE.some((pattern) => pattern.test(text)) ||
    hasBold(text, '**') ||
    hasBold(text, '__') ||
    hasLink(text)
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
 * The text as a message card draws it. Plain text of several lines: the first line a paragraph, the rest
 * bullets. One long plain paragraph: its first sentence, then the rest as bullets. Anything else as it is.
 */
export function ownerMessageDisplayText(text: string): string {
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
  if (lines.length === 1 && lines[0]!.length > PLAIN_TEXT_LONG) {
    const parts = sentences(lines[0]!)
    return parts.length > 1 ? leadWithBullets(parts) : text
  }
  return text
}
