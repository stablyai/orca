export type TerminalIssueKeyLink = {
  key: string
  prefix: string
  startIndex: number
  endIndex: number
}

const ISSUE_KEY_PATTERN = /[A-Z][A-Z0-9_]*-[1-9]\d*/g
const WORD_CHAR = /[A-Za-z0-9_]/
// Why: a key glued to a path, URL, version or branch name is part of that name, not a reference.
const JOINING_CHAR = /[A-Za-z0-9_\-/.:\\]/

// Why: query strings and fragments (`?issue=ENG-56&x`) separate a key with `=`/`&`/`#`, so look back to the word start.
// Scans backward and uses includes() so long runs without spaces stay linear on hover.
function insideUrl(lineText: string, startIndex: number): boolean {
  let wordStart = startIndex
  while (wordStart > 0 && !/\s/.test(lineText[wordStart - 1])) {
    wordStart -= 1
  }
  return lineText.slice(wordStart, startIndex).includes('://')
}

function continuesAfter(lineText: string, endIndex: number): boolean {
  const next = lineText[endIndex] ?? ''
  if (next === '.' || next === ':') {
    return WORD_CHAR.test(lineText[endIndex + 1] ?? '')
  }
  return JOINING_CHAR.test(next)
}

/** Issue keys (`ENG-123`) whose prefix a connected tracker owns; `hasPrefix` keeps `UTF-8` out. */
export function extractTerminalIssueKeyLinks(
  lineText: string,
  hasPrefix: (prefix: string) => boolean
): TerminalIssueKeyLink[] {
  const links: TerminalIssueKeyLink[] = []
  for (const match of lineText.matchAll(ISSUE_KEY_PATTERN)) {
    const startIndex = match.index ?? 0
    const endIndex = startIndex + match[0].length
    const prefix = match[0].slice(0, match[0].lastIndexOf('-'))
    if (
      JOINING_CHAR.test(lineText[startIndex - 1] ?? '') ||
      continuesAfter(lineText, endIndex) ||
      !hasPrefix(prefix) ||
      insideUrl(lineText, startIndex)
    ) {
      continue
    }
    links.push({ key: match[0], prefix, startIndex, endIndex })
  }
  return links
}
