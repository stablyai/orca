// Inline Markdown link parsing; destinations follow CommonMark angle-bracket and balanced/escaped paren rules.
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

function windowsRouteClose(
  text: string,
  destStart: number,
  close: number,
  inProse: boolean
): number {
  // A sentence's closing parenthesis can hide a route folder's earlier `\)`.
  const folderEnd = findSpacedFileDestinationClose(text, destStart)
  if (folderEnd !== undefined && folderEnd < close) {
    // Keep CommonMark's full filename for an unspaced escape such as `a\)b.tsx`.
    const tail = text.slice(folderEnd + 1, close)
    if (
      !/^[\p{L}\p{M}\p{N}_.\\/-]+(?:[:#][\w-]+)*$/u.test(tail) ||
      !/[\p{L}\p{N}]/u.test(tail) ||
      (inProse && !/[\\/]/.test(tail))
    ) {
      return folderEnd
    }
  }
  return close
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

// A literal label can contain ordinary balanced brackets, e.g. [report[1].pdf].
// Yield inside-out without copying outer labels until a pair is actually used.
export function* balancedOpenings(text: string): Generator<{ index: number; destStart: number }> {
  const opens: number[] = []
  for (const { 0: token, index } of text.matchAll(/\\[^]|\[|\]/g)) {
    if (token === '[') {
      opens.push(index)
    } else if (token === ']') {
      const start = opens.pop()
      if (start !== undefined && text[index + 1] === '(') {
        yield { index: start, destStart: index + 2 }
      }
    }
  }
}

/** Replaces `[label](url)` (and optionally `![alt](url)`) links; URLs may use `<...>` or balanced/escaped parens. */
export function replaceInlineLinks(
  text: string,
  onLink: (
    label: string,
    url: string,
    rawUrl: string,
    isImage: boolean,
    isAngle: boolean
  ) => string,
  options?: {
    includeImages?: boolean
    allowEmptyLabel?: boolean
    scan?: 'balanced' | 'destinationsOnly'
    allowSpacedFileDestinations?: boolean
  }
): string {
  if (!text.includes('](')) {
    return text
  }
  const { closes, routeSeparators, unmatchedOpen } = matchParens(text)
  const routeFolders =
    options?.allowSpacedFileDestinations && routeSeparators.size > 0 && text.includes('\\)')
  const parts: string[] = []
  let last = 0
  let stop = -1
  // A final redaction pass can inspect every remaining ](destination) even
  // when deeply nested labels would prevent pairing the opening bracket.
  const openRe =
    options?.scan === 'destinationsOnly'
      ? /\]\(/g
      : options?.allowEmptyLabel
        ? ANY_LINK_OPEN_RE
        : LINK_OPEN_RE
  const openings = options?.scan === 'balanced' ? balancedOpenings(text) : text.matchAll(openRe)
  for (const match of openings) {
    const destStart = 'destStart' in match ? match.destStart : match.index + match[0].length
    if (!options?.allowEmptyLabel && destStart === match.index + 3) {
      continue
    }
    if (match.index < last) {
      continue
    }
    // Why: a malformed `<...>` falls back to bare parsing, as before, so local paths still unwrap.
    const angleClose =
      text.charCodeAt(destStart) === 60 ? findAngleDestinationClose(text, destStart) : undefined
    const isAngle = angleClose !== undefined
    let isSpaced = false
    let close = angleClose ?? closes.get(destStart - 1)
    if (!isAngle) {
      // Why: destStart only grows, so the whitespace search resumes rather than rescans.
      if (stop < destStart) {
        DESTINATION_STOP_RE.lastIndex = destStart
        stop = DESTINATION_STOP_RE.exec(text)?.index ?? text.length
      }
      if (close === undefined || stop < close) {
        if (
          !options?.allowSpacedFileDestinations ||
          (stop < text.length && (text[stop] !== ' ' || text[stop + 1] === "'"))
        ) {
          continue
        }
        // A trailing Windows separator can hide the closing paren from matchParens.
        close = findSpacedFileDestinationClose(text, destStart)
        isSpaced = close !== undefined
      } else if (routeFolders && WINDOWS_DRIVE_PREFIX.test(text.slice(destStart, destStart + 3))) {
        close = windowsRouteClose(
          text,
          destStart,
          close,
          unmatchedOpen !== undefined && unmatchedOpen < match.index
        )
      }
    }
    if (close === undefined || close === destStart) {
      continue
    }
    const isImage = Boolean(
      options?.includeImages && hasUnescapedBangBefore(text, match.index, last)
    )
    const start = isImage ? match.index - 1 : match.index
    const rawUrl = isAngle ? text.slice(destStart + 1, close - 1) : text.slice(destStart, close)
    const url =
      isSpaced && /^[A-Za-z]:[\\/]/.test(rawUrl)
        ? isWindowsRouteDestination(rawUrl)
          ? rawUrl.replace(WINDOWS_PAREN_ESCAPE, '')
          : rawUrl
        : rawUrl.replace(ESCAPED_PAREN_RE, (escaped, paren: string, offset: number) =>
            routeSeparators.has(destStart + offset) ? escaped : paren
          )
    const label = text.slice(match.index + 1, destStart - 2)
    parts.push(text.slice(last, start), onLink(label, url, rawUrl, isImage, isAngle))
    last = close + 1
  }
  parts.push(text.slice(last))
  return parts.join('')
}
