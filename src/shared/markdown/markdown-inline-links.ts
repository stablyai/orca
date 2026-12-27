// Inline Markdown link parsing; destinations follow CommonMark angle-bracket and balanced/escaped paren rules.

// Code spans (\uE000 placeholders) or whitespace end a bare destination.
const DESTINATION_STOP_RE = /[\s\uE000]/g
// Angle-bracket destinations allow spaces and unbalanced parens, stopping on `<`, `>`, line breaks, or code spans.
const ANGLE_STOP_RE = /[<>\r\n\uE000]/g
const PAREN_OR_ESCAPE_RE = /\\[^]|[()]/g
// Only `\(`/`\)` are undone; other backslashes in hrefs stay literal, as before.
const ESCAPED_PAREN_RE = /\\([()])/g

function* linkOpens(text: string, allowEmptyLabel: boolean): Generator<[number, string, number]> {
  const opens: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charCodeAt(i)
    if (char === 92) {
      i += 1
    } else if (char === 91) {
      opens.push(i)
    } else if (char === 93) {
      const start = opens.pop()
      if (
        start !== undefined &&
        text.charCodeAt(i + 1) === 40 &&
        (allowEmptyLabel || i > start + 1)
      ) {
        yield [start, text.slice(start + 1, i), i + 2]
      }
    }
  }
}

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

/** Finds the closing `)` of a CommonMark `<...>` destination; scans each char at most once because `<` stops it. */
function findAngleDestinationClose(text: string, destStart: number): number | undefined {
  ANGLE_STOP_RE.lastIndex = destStart + 1
  const match = ANGLE_STOP_RE.exec(text)
  if (!match || match[0] !== '>' || match.index === destStart + 1) {
    return undefined
  }
  const close = match.index + 1
  return text.charCodeAt(close) === 41 ? close : undefined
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
  for (const [open, label, destStart] of linkOpens(text, options?.allowEmptyLabel ?? false)) {
    if (open < last) {
      continue
    }
    // Why: a malformed `<...>` falls back to bare parsing, as before, so local paths still unwrap.
    const angleClose =
      text.charCodeAt(destStart) === 60 ? findAngleDestinationClose(text, destStart) : undefined
    const isAngle = angleClose !== undefined
    const close = angleClose ?? closes.get(destStart - 1)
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
    const isImage = Boolean(options?.includeImages && hasUnescapedBangBefore(text, open, last))
    const start = isImage ? open - 1 : open
    const rawUrl = isAngle ? text.slice(destStart + 1, close - 1) : text.slice(destStart, close)
    const url = rawUrl.replace(ESCAPED_PAREN_RE, '$1')
    parts.push(text.slice(last, start), onLink(label, url, rawUrl, isImage))
    last = close + 1
  }
  parts.push(text.slice(last))
  return parts.join('')
}
