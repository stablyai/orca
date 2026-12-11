export type TerminalIssueKeyLink = {
  key: string
  prefix: string
  startIndex: number
  endIndex: number
}

// Why the lookbehind: only the start of a word is tried, so a long `[A-Z0-9_]` run stays linear on hover.
const ISSUE_KEY_PATTERN = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]*-[1-9]\d*/g
const WORD_CHAR = /[A-Za-z0-9_]/
// Why: a key glued to a path, URL, version or branch name is part of that name, not a reference.
const JOINING_CHAR = /[A-Za-z0-9_\-/.:\\]/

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
  // Why: query strings and fragments (`?issue=ENG-56&x`) separate a key with `=`/`&`/`#`, so a key
  // is inside a URL when `://` appears earlier in its word. One forward pass keeps hover linear.
  let scanned = 0
  let wordStart = 0
  let schemeAt = -1
  for (const match of lineText.matchAll(ISSUE_KEY_PATTERN)) {
    const startIndex = match.index ?? 0
    const endIndex = startIndex + match[0].length
    for (; scanned < startIndex; scanned += 1) {
      if (/\s/.test(lineText[scanned])) {
        wordStart = scanned + 1
      } else if (scanned >= 2 && lineText.startsWith('://', scanned - 2)) {
        schemeAt = scanned - 2
      }
    }
    const prefix = match[0].slice(0, match[0].lastIndexOf('-'))
    if (
      JOINING_CHAR.test(lineText[startIndex - 1] ?? '') ||
      continuesAfter(lineText, endIndex) ||
      !hasPrefix(prefix) ||
      schemeAt >= wordStart
    ) {
      continue
    }
    links.push({ key: match[0], prefix, startIndex, endIndex })
  }
  return links
}
