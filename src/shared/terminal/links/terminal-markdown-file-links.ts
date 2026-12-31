import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { routeNativeChatHref } from '../../native-chat/file-access/native-chat-href-routing'
import { parseExplicitFileLinkTarget } from '../../file-links/explicit-file-link-target'
import { parseTerminalFileUriDestination } from './terminal-file-uri-link'
import type { ParsedTerminalFileLink } from './terminal-links'

const MAX_DESTINATION_LENGTH = 2048
const ESCAPABLE_PUNCTUATION = /^[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]$/
const MARKDOWN_ESCAPE = /\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g
const NON_ESCAPE_BACKSLASH = /\\(?![!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/
const PARENTHESIZED_WINDOWS_FOLDER = /^\([^()<>/\\\s]+\)(?=[/\\])/
// Same relative roots chat reads as Windows paths (`windows-path-text.ts`): `.\`, `..\`, `~\`, `%VAR%\`, `$VAR\`.
const WINDOWS_RELATIVE_ROOT = /^(?:\.{1,2}|~|%\w+(?:\([Xx]86\))?%|\$(?:env:)?[A-Za-z_]\w*)\\/

type MarkdownDestination = { start: number; end: number; closingIndex: number; angle: boolean }

function skipWhitespace(text: string, index: number, limit: number): number {
  while (index < limit && /\s/.test(text[index])) {
    index += 1
  }
  return index
}

function findClosingIndex(text: string, index: number, limit: number): number | null {
  const afterWhitespace = skipWhitespace(text, index, limit)
  if (text[afterWhitespace] === ')') {
    return afterWhitespace
  }
  const quote = text[afterWhitespace]
  if (afterWhitespace === index || (quote !== '"' && quote !== "'" && quote !== '(')) {
    return null
  }
  const closeQuote = quote === '(' ? ')' : quote
  let cursor = afterWhitespace + 1
  while (cursor < limit) {
    if (text[cursor] === '\\' && ESCAPABLE_PUNCTUATION.test(text[cursor + 1] ?? '')) {
      cursor += 2
      continue
    }
    if (text[cursor] === closeQuote) {
      const closing = skipWhitespace(text, cursor + 1, limit)
      return text[closing] === ')' ? closing : null
    }
    cursor += 1
  }
  return null
}

function readDestination(text: string, openingIndex: number): MarkdownDestination | null {
  const limit = Math.min(text.length, openingIndex + MAX_DESTINATION_LENGTH + 1)
  let start = skipWhitespace(text, openingIndex + 1, limit)
  const angle = text[start] === '<'
  if (angle) {
    start += 1
  }
  let depth = 0
  let fallbackEnd: number | undefined
  for (let cursor = start; cursor < limit; cursor += 1) {
    const char = text[cursor]
    if (char === '\\' && ESCAPABLE_PUNCTUATION.test(text[cursor + 1] ?? '')) {
      if (
        !angle &&
        depth === 0 &&
        text[cursor + 1] === '(' &&
        isWindowsAbsolutePathLike(text.slice(start, start + 3))
      ) {
        const folder = PARENTHESIZED_WINDOWS_FOLDER.exec(text.slice(cursor + 1, limit))
        if (folder) {
          cursor += folder[0].length
          // Keep the Markdown closing point if the Windows path has no valid ending.
          fallbackEnd ??= cursor
          continue
        }
      }
      cursor += 1
      continue
    }
    if (char === '\n' || char === '\r' || char === '<') {
      break
    }
    if (fallbackEnd !== undefined && text.startsWith('](', cursor)) {
      break
    }
    if (angle ? char === '>' : depth === 0 && (char === ')' || /\s/.test(char))) {
      const closingIndex = findClosingIndex(text, angle ? cursor + 1 : cursor, limit)
      if (closingIndex !== null && cursor > start) {
        return { start, end: cursor, closingIndex, angle }
      }
      break
    }
    if (!angle) {
      if (char === '(') {
        depth += 1
      }
      if (char === ')') {
        depth -= 1
      }
    }
  }
  return fallbackEnd === undefined
    ? null
    : { start, end: fallbackEnd, closingIndex: fallbackEnd, angle }
}

// Why: Windows destinations use backslash as a separator (`C:\me\.config`, `src\.config`), not an escape.
function unescapeMarkdownDestination(destination: string): string {
  if (
    isWindowsAbsolutePathLike(destination) ||
    (!destination.includes('/') &&
      (!/\\[)\]#]/.test(destination) || WINDOWS_RELATIVE_ROOT.test(destination))) ||
    NON_ESCAPE_BACKSLASH.test(destination)
  ) {
    return destination
  }
  return destination.replace(MARKDOWN_ESCAPE, '$1')
}

export function parseTerminalMarkdownFileHref(
  href: string,
  { allowUnencodedSpaces = false }: { allowUnencodedSpaces?: boolean } = {}
): Pick<ParsedTerminalFileLink, 'pathText' | 'line' | 'column'> | null {
  if (/^file:/i.test(href)) {
    return parseTerminalFileUriDestination(href, { allowUnencodedSpaces })
  }
  const route = routeNativeChatHref(href)
  if (route.kind !== 'file') {
    return null
  }
  const target = parseExplicitFileLinkTarget(route.pathText, { allowRelativeDirectoryPath: true })
  if (!target) {
    return null
  }
  return {
    ...target,
    line: target.line ?? route.line,
    column: target.column ?? route.column
  }
}

function toMarkdownFileLink(
  text: string,
  destination: MarkdownDestination,
  href: string
): ParsedTerminalFileLink | null {
  const target = parseTerminalMarkdownFileHref(href, {
    allowUnencodedSpaces: destination.angle
  })
  if (!target) {
    return null
  }
  return {
    ...target,
    startIndex: destination.start,
    endIndex: destination.end,
    displayText: text.slice(destination.start, destination.end)
  }
}

export function detectTerminalMarkdownFileLinks(text: string): {
  links: ParsedTerminalFileLink[]
  guesses: ParsedTerminalFileLink[]
  remainingText: string
} {
  const links: ParsedTerminalFileLink[] = []
  const guesses: ParsedTerminalFileLink[] = []
  if (!text.includes('](')) {
    return { links, guesses, remainingText: text }
  }
  const openings: { start: number; isImage: boolean }[] = []
  const maskedRanges: [start: number, end: number][] = []
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\' && ESCAPABLE_PUNCTUATION.test(text[index + 1] ?? '')) {
      index += 1
      continue
    }
    if (char === '[' || (char === '!' && text[index + 1] === '[')) {
      const isImage = char === '!'
      if (isImage) {
        index += 1
      }
      openings.push({ start: index, isImage })
      continue
    }
    if (char !== ']') {
      continue
    }
    const opening = openings.pop()
    if (!opening || text[index + 1] !== '(' || /[\\/]/.test(text[opening.start - 1] ?? '')) {
      continue
    }
    const destination = readDestination(text, index + 1)
    if (!destination) {
      continue
    }
    const written = text.slice(destination.start, destination.end)
    const href = unescapeMarkdownDestination(written)
    const link = toMarkdownFileLink(text, destination, href)
    if (link) {
      links.push(link)
    }
    // Why: `src\#a.md` may be a Windows folder or an escaped `#`; the host keeps the reading that exists.
    const literalLink =
      href !== written && !written.includes('/')
        ? toMarkdownFileLink(text, destination, written)
        : null
    if (literalLink) {
      guesses.push(literalLink)
    }
    // An enclosing link already covers the image ranges it contains.
    // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView has no Array#at
    while (maskedRanges.length > 0 && maskedRanges[maskedRanges.length - 1][0] >= opening.start) {
      maskedRanges.pop()
    }
    maskedRanges.push([opening.start, destination.closingIndex + 1])
    index = destination.closingIndex
    if (!opening.isImage) {
      openings.length = 0
    }
  }
  // Keep offsets while preventing path-like labels and syntax from becoming other file targets.
  const parts: string[] = []
  let unclaimedStart = 0
  for (const [start, end] of maskedRanges) {
    parts.push(text.slice(unclaimedStart, start), ' '.repeat(end - start))
    unclaimedStart = end
  }
  parts.push(text.slice(unclaimedStart))
  return { links, guesses, remainingText: parts.join('') }
}
