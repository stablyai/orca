// Inline Markdown link parsing; destinations follow CommonMark balanced/escaped paren rules.

// Why: a label stops at an unescaped `[`, and a `[` after an odd backslash run is escaped and
// never opens one, so each bracket run is scanned once, not once per opener.
const LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])+)\]\(/g
const ANY_LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])*)\]\(/g
// Code spans (\uE000 placeholders) or whitespace end a destination.
const DESTINATION_STOP_RE = /[\s\uE000]/g
const PAREN_OR_ESCAPE_RE = /\\[^]|[()]/g
// Only `\(`/`\)` are undone; other backslashes in hrefs stay literal, as before.
const ESCAPED_PAREN_RE = /\\([()])/g
// Why: `<url>` brackets only delimit; callers re-emit the bare URL, which Lark cards also parse.
const ANGLE_DESTINATION_RE = /^<([^<>]*)>$/

/** Maps each unescaped `(` to its balanced `)` in one pass. */
function matchParens(text: string): Map<number, number> {
  const closes = new Map<number, number>()
  const opens: number[] = []
  for (const { 0: token, index } of text.matchAll(PAREN_OR_ESCAPE_RE)) {
    if (token === '(') {
      opens.push(index)
    } else if (token === ')') {
      const open = opens.pop()
      if (open !== undefined) {
        closes.set(open, index)
      }
    }
  }
  return closes
}

function hasUnescapedBangBefore(text: string, index: number, minStart: number): boolean {
  const bang = index - 1
  if (bang < minStart || text.charCodeAt(bang) !== 33) {
    return false
  }
  let slashes = 0
  for (let i = bang - 1; i >= 0 && text.charCodeAt(i) === 92; i -= 1) {
    slashes += 1
  }
  return slashes % 2 === 0
}

/** Replaces `[label](url)` (and optionally `![alt](url)`) links; URLs may hold balanced or escaped parens. */
export function replaceInlineLinks(
  text: string,
  onLink: (label: string, url: string, rawUrl: string, isImage: boolean) => string,
  options?: { includeImages?: boolean; allowEmptyLabel?: boolean }
): string {
  if (!text.includes('](')) {
    return text
  }
  const closes = matchParens(text)
  const parts: string[] = []
  let last = 0
  let stop = -1
  const openRe = options?.allowEmptyLabel ? ANY_LINK_OPEN_RE : LINK_OPEN_RE
  for (const match of text.matchAll(openRe)) {
    const destStart = match.index + match[0].length
    const close = closes.get(destStart - 1)
    if (match.index < last || close === undefined || close === destStart) {
      continue
    }
    // Why: destStart only grows, so the whitespace search resumes rather than rescans.
    if (stop < destStart) {
      DESTINATION_STOP_RE.lastIndex = destStart
      stop = DESTINATION_STOP_RE.exec(text)?.index ?? text.length
    }
    if (stop < close) {
      continue
    }
    const isImage = Boolean(
      options?.includeImages && hasUnescapedBangBefore(text, match.index, last)
    )
    const start = isImage ? match.index - 1 : match.index
    const rawUrl = text.slice(destStart, close).replace(ANGLE_DESTINATION_RE, '$1')
    const url = rawUrl.replace(ESCAPED_PAREN_RE, '$1')
    parts.push(text.slice(last, start), onLink(match[1] ?? '', url, rawUrl, isImage))
    last = close + 1
  }
  parts.push(text.slice(last))
  return parts.join('')
}
