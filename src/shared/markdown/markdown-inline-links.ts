// Inline Markdown link parsing; destinations follow CommonMark angle-bracket and balanced/escaped paren rules.

// Why: a label stops at an unescaped `[`, and a `[` after an odd backslash run is escaped and
// never opens one, so each bracket run is scanned once, not once per opener.
const LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])+)\]\(/g
const ANY_LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])*)\]\(/g
// Code spans (\uE000 placeholders) or whitespace end a bare destination.
const DESTINATION_STOP_RE = /[\s\uE000]/g
// Angle-bracket destinations allow spaces and unbalanced parens, stopping on `<`, `>`, line breaks, or code spans.
const ANGLE_STOP_RE = /[<>\r\n\uE000]/g
const LINK_DELIMITER_RE = /\\[^]|["'()]/g
// CommonMark whitespace around a link title: spaces, tabs and line endings.
const TITLE_GAP_RE = /[ \t\r\n]+/y
const TITLE_TRAILING_SPACE_RE = /[ \t\r\n]*/y
// Only `\(`/`\)` are undone; other backslashes in hrefs stay literal, as before.
const ESCAPED_PAREN_RE = /\\([()])/g

type InlineDestination = {
  rawUrl: string
  /** The authored title with its separating whitespace, or '' when the link has none. */
  rawSuffix: string
  /** Index of the link's closing `)`. */
  close: number
}

/** Maps each unescaped `(` to its balanced `)`, and each title opener (`"`, `'`, `(`) to its title closer, in one pass. */
function scanLinkDelimiters(text: string): {
  closes: Map<number, number>
  titles: Map<number, number>
} {
  const closes = new Map<number, number>()
  const titles = new Map<number, number>()
  const opens: number[] = []
  let pendingParens: number[] = []
  let doubleOpen = -1
  let singleOpen = -1
  for (const { 0: token, index } of text.matchAll(LINK_DELIMITER_RE)) {
    if (token === '(') {
      opens.push(index)
      pendingParens.push(index)
    } else if (token === ')') {
      const open = opens.pop()
      if (open !== undefined) {
        closes.set(open, index)
      }
      for (const pending of pendingParens) {
        titles.set(pending, index)
      }
      pendingParens = []
    } else if (token === '"') {
      if (doubleOpen !== -1) {
        titles.set(doubleOpen, index)
      }
      doubleOpen = index
    } else if (token === "'") {
      if (singleOpen !== -1) {
        titles.set(singleOpen, index)
      }
      singleOpen = index
    }
  }
  return { closes, titles }
}

/** Closing `)` when whitespace at `from` leads into a CommonMark title (`"…"`, `'…'` or `(…)`). */
function findTitledClose(
  text: string,
  from: number,
  titles: ReadonlyMap<number, number>
): number | undefined {
  TITLE_GAP_RE.lastIndex = from
  if (!TITLE_GAP_RE.test(text)) {
    return undefined
  }
  const close = titles.get(TITLE_GAP_RE.lastIndex)
  if (close === undefined) {
    return undefined
  }
  TITLE_TRAILING_SPACE_RE.lastIndex = close + 1
  TITLE_TRAILING_SPACE_RE.test(text)
  const end = TITLE_TRAILING_SPACE_RE.lastIndex
  return text.charCodeAt(end) === 41 ? end : undefined
}

/** Finds a CommonMark `<...>` destination and its closing `)`; scans each char at most once because `<` stops it. */
function findAngleDestination(
  text: string,
  destStart: number,
  titles: ReadonlyMap<number, number>
): InlineDestination | undefined {
  ANGLE_STOP_RE.lastIndex = destStart + 1
  const match = ANGLE_STOP_RE.exec(text)
  if (!match || match[0] !== '>' || match.index === destStart + 1) {
    return undefined
  }
  const afterAngle = match.index + 1
  const close =
    text.charCodeAt(afterAngle) === 41 ? afterAngle : findTitledClose(text, afterAngle, titles)
  return close === undefined
    ? undefined
    : {
        rawUrl: text.slice(destStart + 1, match.index),
        rawSuffix: text.slice(afterAngle, close),
        close
      }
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

/** Replaces `[label](url)` (and optionally `![alt](url)`) links; URLs may use `<...>`, balanced/escaped parens and a CommonMark title. */
export function replaceInlineLinks(
  text: string,
  onLink: (
    label: string,
    url: string,
    rawUrl: string,
    isImage: boolean,
    rawSuffix: string
  ) => string,
  options?: { includeImages?: boolean; allowEmptyLabel?: boolean }
): string {
  if (!text.includes('](')) {
    return text
  }
  const { closes, titles } = scanLinkDelimiters(text)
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
    let destination =
      text.charCodeAt(destStart) === 60 ? findAngleDestination(text, destStart, titles) : undefined
    if (!destination) {
      // Why: destStart only grows, so the whitespace search resumes rather than rescans.
      if (stop < destStart) {
        DESTINATION_STOP_RE.lastIndex = destStart
        stop = DESTINATION_STOP_RE.exec(text)?.index ?? text.length
      }
      const close = closes.get(destStart - 1)
      if (close === undefined || close === destStart) {
        continue
      }
      if (stop < close) {
        const titledClose = stop > destStart ? findTitledClose(text, stop, titles) : undefined
        if (titledClose === undefined) {
          continue
        }
        destination = {
          rawUrl: text.slice(destStart, stop),
          rawSuffix: text.slice(stop, titledClose),
          close: titledClose
        }
      } else {
        destination = { rawUrl: text.slice(destStart, close), rawSuffix: '', close }
      }
    }
    const isImage = Boolean(
      options?.includeImages && hasUnescapedBangBefore(text, match.index, last)
    )
    const start = isImage ? match.index - 1 : match.index
    const url = destination.rawUrl.replace(ESCAPED_PAREN_RE, '$1')
    parts.push(
      text.slice(last, start),
      onLink(match[1] ?? '', url, destination.rawUrl, isImage, destination.rawSuffix)
    )
    last = destination.close + 1
  }
  parts.push(text.slice(last))
  return parts.join('')
}
