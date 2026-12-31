// Inline Markdown link parsing; destinations follow CommonMark angle-bracket and balanced/escaped paren rules.
import { isEscapedAt } from './markdown-plain-delimiters'
import {
  isSpacedFileDestination,
  isWindowsRouteDestination,
  spacedDestinationReader,
  windowsFileTailReader,
  WINDOWS_DRIVE_PREFIX,
  WINDOWS_ROUTE_GROUP
} from './markdown-spaced-file-destination'

// Why: brackets in a label pair up at most two deep (`app/[[...slug]]/page.tsx`) and never hold a link,
// so each character is scanned a fixed number of times, not once per opener. A `[` after an odd
// backslash run is escaped and never opens one.
const LABEL_CHAR = String.raw`\\[^]|[^[\]\\]`
const LABEL_BRACKETS = String.raw`\[(?:${LABEL_CHAR}|\[(?:${LABEL_CHAR})*\](?!\())*\](?!\()`
const LINK_OPEN = String.raw`\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:${LABEL_CHAR}|${LABEL_BRACKETS})`
const LINK_OPEN_RE = new RegExp(String.raw`${LINK_OPEN}+)\]\(`, 'g')
const ANY_LINK_OPEN_RE = new RegExp(String.raw`${LINK_OPEN}*)\]\(`, 'g')
// Code spans (\uE000 placeholders) or whitespace end a bare destination.
const DESTINATION_STOP_RE = /[\s\uE000]/g
// Group prose can already have a quoted title masked to spaces. Match only a complete suffix.
const LINK_TITLE = /\s+(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))\s*)?\)/y
// A paragraph ends at a blank line, and its links with it.
const BLANK_LINE_RE = /(?:\r\n|\n|\r(?!\n))[ \t]*[\r\n]/

function titleClose(text: string, from: number): number | undefined {
  LINK_TITLE.lastIndex = from
  const suffix = LINK_TITLE.exec(text)?.[0]
  return suffix === undefined || BLANK_LINE_RE.test(suffix) ? undefined : from + suffix.length - 1
}

// Angle-bracket destinations allow spaces and unbalanced parens, stopping on `<`, `>`, line breaks, or code spans.
const ANGLE_STOP_RE = /[<>\r\n\uE000]/g
const PAREN_OR_ESCAPE_RE = /\\[^]|[()]/g
const WINDOWS_ROUTE_GROUP_RE = new RegExp(WINDOWS_ROUTE_GROUP, 'y')
// In spaced drive paths `\(draft).pdf` starts a segment, while `a\(1\).pdf` has escaped parentheses.
const WINDOWS_PAREN_ESCAPE = /\\(?=\)|\([^()\\/]*\\\))/g
const ESCAPED_PAREN_RE = /\\([()])/g

/** Maps each unescaped `(` to its balanced `)` in one pass. */
function matchParens(text: string) {
  const closes = new Map<number, number>()
  const routeSeparators = new Set<number>()
  const opens: number[] = []
  for (const { 0: token, index } of text.matchAll(PAREN_OR_ESCAPE_RE)) {
    if (token === '(') {
      opens.push(index)
    } else if (token === '\\(') {
      const open = opens.at(-1)
      if (
        open === undefined ||
        text[open - 1] !== ']' ||
        !WINDOWS_DRIVE_PREFIX.test(text.slice(open + 1, open + 4))
      ) {
        continue
      }
      // In C:\app\(auth)\page.tsx the backslash separates folders, even before the '('.
      WINDOWS_ROUTE_GROUP_RE.lastIndex = index
      if (WINDOWS_ROUTE_GROUP_RE.test(text)) {
        routeSeparators.add(index)
        opens.push(index + 1)
      }
    } else if (token === ')') {
      const open = opens.pop()
      if (open !== undefined) {
        closes.set(open, index)
      }
    }
  }
  return { closes, routeSeparators, unmatchedOpen: opens[0] }
}

/** A later destination starts with an unescaped `<`, which always stops this scan. */
function findAngleDestinationEnd(
  text: string,
  destStart: number,
  preview = false
): number | undefined {
  ANGLE_STOP_RE.lastIndex = destStart + 1
  let match = ANGLE_STOP_RE.exec(text)
  while (
    preview &&
    match &&
    (match[0] === '<' || match[0] === '>') &&
    isEscapedAt(text, match.index)
  ) {
    match = ANGLE_STOP_RE.exec(text)
  }
  if (!match || match[0] !== '>' || match.index === destStart + 1) {
    return undefined
  }
  return match.index + 1
}

function findSpacedFileDestinationClose(text: string, destStart: number): number | undefined {
  const read = spacedDestinationReader()
  const fileTail = windowsFileTailReader(text, destStart, text.length)
  for (let i = destStart; i < text.length; i += 1) {
    const step = read(text.charCodeAt(i))
    if (step === 'none' || text[i] === '\uE000') {
      return undefined
    }
    if (step === 'end' || (step === 'escapedEnd' && !fileTail(i))) {
      const path = text.slice(destStart, i)
      return isSpacedFileDestination(path) ||
        (step === 'escapedEnd' && isWindowsRouteDestination(path))
        ? i
        : undefined
    }
  }
  return undefined
}

function hasUnescapedBangBefore(text: string, index: number, minStart: number): boolean {
  const bang = index - 1
  return bang >= minStart && text.charCodeAt(bang) === 33 && !isEscapedAt(text, bang)
}

type InlineLinkOptions = {
  includeImages?: boolean
  allowEmptyLabel?: boolean
  /** For label-only previews, accept padded and empty destinations. */
  previewLabels?: boolean
  allowTitles?: boolean
  allowSpacedFileDestinations?: boolean
}
type LinkDestination = { urlEnd: number; close: number; isAngle: boolean; isSpaced: boolean }

// Why: a malformed `<...>` falls back to bare parsing, as before, so local paths still unwrap.
function readAngleDestination(
  text: string,
  destStart: number,
  options?: InlineLinkOptions
): LinkDestination | undefined {
  if (text.charCodeAt(destStart) !== 60) {
    return undefined
  }
  const urlEnd = findAngleDestinationEnd(text, destStart, options?.previewLabels)
  if (urlEnd === undefined) {
    return undefined
  }
  let close: number | undefined = urlEnd
  if (text[urlEnd] !== ')') {
    close = options?.allowTitles ? titleClose(text, urlEnd) : undefined
  }
  return close === undefined ? undefined : { urlEnd, close, isAngle: true, isSpaced: false }
}

/** Reads where a link's URL and the link itself end. Ask in rising order, so searches resume. */
function linkDestinationReader(
  text: string,
  { closes, routeSeparators, unmatchedOpen }: ReturnType<typeof matchParens>,
  options?: InlineLinkOptions
): (linkStart: number, destStart: number, open: number) => LinkDestination | undefined {
  const routeFolders =
    options?.allowSpacedFileDestinations && routeSeparators.size > 0 && text.includes('\\)')
  let stop = -1
  let titledClose: number | undefined
  return (linkStart, destStart, open) => {
    // Leading space can introduce a title without an address: [Draft]( "a title").
    if (options?.previewLabels && options.allowTitles && destStart > open + 1) {
      const close = titleClose(text, open + 1)
      if (close !== undefined) {
        return { urlEnd: destStart, close, isAngle: false, isSpaced: false }
      }
    }
    const angle = readAngleDestination(text, destStart, options)
    if (angle) {
      return angle
    }
    // Why: destStart only grows, so the whitespace search resumes rather than rescans.
    if (stop < destStart) {
      DESTINATION_STOP_RE.lastIndex = destStart
      stop = DESTINATION_STOP_RE.exec(text)?.index ?? text.length
      titledClose = options?.allowTitles ? titleClose(text, stop) : undefined
    }
    const close = closes.get(open)
    // A quoted title can contain a lone parenthesis. Its own closing quote and
    // final ')' delimit the preview unless the destination already ended.
    if (
      titledClose !== undefined &&
      stop > destStart &&
      (titledClose === close || (options?.previewLabels && (close === undefined || close > stop)))
    ) {
      return { urlEnd: stop, close: titledClose, isAngle: false, isSpaced: false }
    }
    if (close === undefined || stop < close) {
      if (
        !options?.allowSpacedFileDestinations ||
        (stop < text.length && (text[stop] !== ' ' || text[stop + 1] === "'"))
      ) {
        return undefined
      }
      // A trailing Windows separator can hide the closing paren from matchParens.
      const spacedClose = findSpacedFileDestinationClose(text, destStart)
      return spacedClose === undefined || spacedClose === destStart
        ? undefined
        : { urlEnd: spacedClose, close: spacedClose, isAngle: false, isSpaced: true }
    }
    let end = close
    if (routeFolders && WINDOWS_DRIVE_PREFIX.test(text.slice(destStart, destStart + 3))) {
      // A sentence's closing parenthesis can hide a route folder's earlier `\)`.
      const folderEnd = findSpacedFileDestinationClose(text, destStart)
      if (folderEnd !== undefined && folderEnd < close) {
        // Keep CommonMark's full filename for an unspaced escape such as `a\)b.tsx`.
        const tail = text.slice(folderEnd + 1, close)
        const inProse = unmatchedOpen !== undefined && unmatchedOpen < linkStart
        if (
          !/^[\p{L}\p{M}\p{N}_.\\/-]+(?:[:#][\w-]+)*$/u.test(tail) ||
          !/[\p{L}\p{N}]/u.test(tail) ||
          (inProse && !/[\\/]/.test(tail))
        ) {
          end = folderEnd
        }
      }
    }
    return end === destStart && !options?.previewLabels
      ? undefined
      : { urlEnd: end, close: end, isAngle: false, isSpaced: false }
  }
}

/** Replaces `[label](url)` (and optionally `![alt](url)`) links; URLs may use `<...>` or balanced/escaped parens. */
export function replaceInlineLinks(
  text: string,
  onLink: (label: string, url: string, rawUrl: string, isImage: boolean, start: number) => string,
  options?: InlineLinkOptions
): string {
  if (!text.includes('](')) {
    return text
  }
  const parens = matchParens(text)
  const readDestination = linkDestinationReader(text, parens, options)
  const parts: string[] = []
  let last = 0
  const openRe = options?.allowEmptyLabel ? ANY_LINK_OPEN_RE : LINK_OPEN_RE
  for (const match of text.matchAll(openRe)) {
    const open = match.index + match[0].length - 1
    if (match.index < last) {
      continue
    }
    let destStart = open + 1
    if (options?.previewLabels) {
      while (text[destStart] === ' ' || text[destStart] === '\t') {
        destStart++
      }
    }
    const destination = readDestination(match.index, destStart, open)
    if (!destination) {
      continue
    }
    const { urlEnd, close, isAngle, isSpaced } = destination
    const isImage = Boolean(
      options?.includeImages && hasUnescapedBangBefore(text, match.index, last)
    )
    const start = isImage ? match.index - 1 : match.index
    const rawUrl = isAngle ? text.slice(destStart + 1, urlEnd - 1) : text.slice(destStart, urlEnd)
    const url =
      isSpaced && /^[A-Za-z]:[\\/]/.test(rawUrl)
        ? isWindowsRouteDestination(rawUrl)
          ? rawUrl.replace(WINDOWS_PAREN_ESCAPE, '')
          : rawUrl
        : rawUrl.replace(ESCAPED_PAREN_RE, (escaped, paren: string, offset: number) =>
            parens.routeSeparators.has(destStart + offset) ? escaped : paren
          )
    parts.push(text.slice(last, start), onLink(match[1] ?? '', url, rawUrl, isImage, start))
    last = close + 1
  }
  parts.push(text.slice(last))
  return parts.join('')
}
