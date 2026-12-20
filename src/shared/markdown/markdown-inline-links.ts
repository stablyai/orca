// Inline Markdown link parsing; destinations follow CommonMark angle-bracket and balanced/escaped paren rules.

// Why: a label stops at an unescaped `[`, and a `[` after an odd backslash run is escaped and
// never opens one, so each bracket run is scanned once, not once per opener.
const LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])+)\]\(/g
const ANY_LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])*)\]\(/g
// Code spans (\uE000 placeholders) or whitespace end a bare destination.
const DESTINATION_STOP_RE = /[\s\uE000]/g
// Angle-bracket destinations allow spaces and unbalanced parens, stopping on `<`, `>`, line breaks, or code spans.
const ANGLE_STOP_RE = /[<>\r\n\uE000]/g
const PAREN_OR_ESCAPE_RE = /\\[^]|[()]/g
// Only `\(`/`\)` are undone; other backslashes in hrefs stay literal, as before.
const ESCAPED_PAREN_RE = /\\([()])/g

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

function skipSpacesAndTabs(text: string, index: number): number {
  let i = index
  while (i < text.length) {
    const ch = text.charCodeAt(i)
    if (ch !== 32 && ch !== 9) {
      break
    }
    i += 1
  }
  return i
}

/** Finds the end index (exclusive) of a CommonMark link title (`"..."`, `'...'`, or `(...)`). */
function findLinkTitleEnd(text: string, start: number): number | undefined {
  const open = text.charCodeAt(start)
  if (open !== 34 && open !== 39 && open !== 40) {
    return undefined
  }
  const close = open === 40 ? 41 : open
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    if (ch === 92) {
      i += 1
    } else if (open === 40 && ch === 40) {
      return undefined
    } else if (ch === close) {
      return i + 1
    }
  }
  return undefined
}

/** Finds the destination end and closing `)` of a CommonMark `<...>` destination (with optional title). */
function findAngleDestinationClose(
  text: string,
  destStart: number
): { destEnd: number; close: number } | undefined {
  ANGLE_STOP_RE.lastIndex = destStart + 1
  const match = ANGLE_STOP_RE.exec(text)
  if (!match || match[0] !== '>' || match.index === destStart + 1) {
    return undefined
  }
  const destEnd = match.index
  const afterDest = destEnd + 1
  let close = skipSpacesAndTabs(text, afterDest)
  if (close > afterDest && text.charCodeAt(close) !== 41) {
    const titleEnd = findLinkTitleEnd(text, close)
    if (titleEnd === undefined) {
      return undefined
    }
    close = skipSpacesAndTabs(text, titleEnd)
  }
  return text.charCodeAt(close) === 41 ? { destEnd, close } : undefined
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

/** Replaces `[label](url)` (and optionally `![alt](url)`) links; URLs may use `<...>` or balanced/escaped parens. */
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
    if (match.index < last) {
      continue
    }
    // Why: a malformed `<...>` falls back to bare parsing, as before, so local paths still unwrap.
    const angle =
      text.charCodeAt(destStart) === 60 ? findAngleDestinationClose(text, destStart) : undefined
    const isAngle = angle !== undefined
    const close = angle?.close ?? closes.get(destStart - 1)
    if (close === undefined || close === destStart) {
      continue
    }
    if (!isAngle) {
      // Why: destStart only grows, so the whitespace search resumes rather than rescans.
      if (stop < destStart) {
        DESTINATION_STOP_RE.lastIndex = destStart
        stop = DESTINATION_STOP_RE.exec(text)?.index ?? text.length
      }
      if (stop < close) {
        continue
      }
    }
    const isImage = Boolean(
      options?.includeImages && hasUnescapedBangBefore(text, match.index, last)
    )
    const start = isImage ? match.index - 1 : match.index
    const rawUrl = isAngle ? text.slice(destStart + 1, angle.destEnd) : text.slice(destStart, close)
    const url = rawUrl.replace(ESCAPED_PAREN_RE, '$1')
    parts.push(text.slice(last, start), onLink(match[1] ?? '', url, rawUrl, isImage))
    last = close + 1
  }
  parts.push(text.slice(last))
  return parts.join('')
}
