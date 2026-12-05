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
const URL_SCHEME = /[A-Za-z][A-Za-z0-9+.-]*:\/\//

// Why: query strings and fragments (`?issue=ENG-56&x`) separate a key with `=`/`&`/`#`, so check the whole word.
function insideUrl(lineText: string, startIndex: number, endIndex: number): boolean {
  const wordStart = lineText.slice(0, startIndex).search(/\S*$/)
  const after = lineText.slice(endIndex).search(/\s/)
  const wordEnd = after === -1 ? lineText.length : endIndex + after
  return URL_SCHEME.test(lineText.slice(wordStart, wordEnd))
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
      insideUrl(lineText, startIndex, endIndex) ||
      !hasPrefix(prefix)
    ) {
      continue
    }
    links.push({ key: match[0], prefix, startIndex, endIndex })
  }
  return links
}
