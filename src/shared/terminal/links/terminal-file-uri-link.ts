import { parseLineColumn, type LineHashLocation } from '../../file-links/file-link-location'
import { resolveTerminalFileUrlTarget } from './terminal-file-url-target'
import { isProseUrlTerminator } from '../../text/prose-url-boundary'
import type { ParsedTerminalFileLink } from './terminal-links'

// Share OSC 8 resolution for plain file URIs missed by HTTP/local-path detectors.

const MAX_FILE_URI_LENGTH = 2048
// Bound file URI candidates before URL parsing/filesystem probes so dumped tokens cannot stall hover.
// Why one slash: Java's File.toURI() (the Nu Html Checker, for one) prints `file:/home/a.html` and `file:/C:/a.html`.
const FILE_URI_TOKEN = /file:\/\/?[^\s"`<>|]{1,2049}/
const FILE_URI_REGEX = new RegExp(`\\b${FILE_URI_TOKEN.source}`, 'gi')
const FILE_URI_DESTINATION_REGEX = new RegExp(`^${FILE_URI_TOKEN.source}$`, 'i')
// A scheme with no path (`file:/`, `file://` in prose) would otherwise resolve to the filesystem root.
const SCHEME_ONLY_FILE_URI_REGEX = /^file:\/*$/i

const TRAILING_PROSE_CHARS = new Set(['.', ',', ';', ':', '!', '?', '>', '"', "'", '`'])

function trimTrailingProse(uriText: string): string {
  let parentheses = 0
  let brackets = 0
  let braces = 0
  for (const char of uriText) {
    parentheses += char === ')' ? 1 : char === '(' ? -1 : 0
    brackets += char === ']' ? 1 : char === '[' ? -1 : 0
    braces += char === '}' ? 1 : char === '{' ? -1 : 0
  }

  let end = uriText.length
  while (end > 0) {
    const char = uriText[end - 1]
    if (TRAILING_PROSE_CHARS.has(char)) {
      end -= 1
      continue
    }
    // Preserve balanced filename parentheses; trim only unmatched prose closers from standard unescaped file URIs.
    if (char === ')' && parentheses > 0) {
      parentheses -= 1
      end -= 1
      continue
    }
    if (char === ']' && brackets > 0) {
      brackets -= 1
      end -= 1
      continue
    }
    if (char === '}' && braces > 0) {
      braces -= 1
      end -= 1
      continue
    }
    break
  }
  return uriText.slice(0, end)
}

// Reject remote hostnames in this platform-free pass; local probes cannot resolve them. OSC handling retains Windows UNC support with its platform context.
function toFileUriLink(uriText: string, startIndex: number): ParsedTerminalFileLink | null {
  if (SCHEME_ONLY_FILE_URI_REGEX.test(uriText)) {
    return null
  }
  let url: URL
  try {
    url = new URL(uriText)
  } catch {
    return null
  }
  const target = resolveTerminalFileUrlTarget(url, { positionAfterQuery: true })
  if (!target) {
    return null
  }
  return {
    pathText: target.filePath,
    line: target.line,
    column: target.column,
    startIndex,
    endIndex: startIndex + uriText.length,
    displayText: uriText
  }
}

export function parseTerminalFileUriDestination(
  uriText: string,
  { allowUnencodedSpaces = false }: { allowUnencodedSpaces?: boolean } = {}
): ParsedTerminalFileLink | null {
  if (uriText.length > MAX_FILE_URI_LENGTH) {
    return null
  }
  // Why: angle-bracket Markdown destinations allow raw spaces; `_` keeps the URI character check.
  const validationText = allowUnencodedSpaces ? uriText.replaceAll(' ', '_') : uriText
  if (!FILE_URI_DESTINATION_REGEX.test(validationText)) {
    return null
  }
  return toFileUriLink(uriText, 0)
}

// Node appends :line:column after the whole module URL. Outside stack frames a fragment can hold a time.
function nodeFramePosition(
  lineText: string,
  link: ParsedTerminalFileLink
): LineHashLocation | null {
  if (!link.displayText.includes('#')) {
    return null
  }
  const match = /:(\d+):(\d+)$/.exec(link.displayText)
  if (!match) {
    return null
  }
  const before = lineText.slice(0, link.startIndex)
  const after = lineText.slice(link.endIndex).trimEnd()
  const isFrame =
    after === ')'
      ? /^\s*at [^(\r\n]+ \($/.test(before)
      : after === '' && /^\s*at (?:async )?$/.test(before)
  return isFrame ? parseLineColumn(match[1], match[2]) : null
}

export function detectTerminalFileUriLinks(
  lineText: string,
  guesses?: ParsedTerminalFileLink[]
): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = []
  for (const match of lineText.matchAll(FILE_URI_REGEX)) {
    const startIndex = match.index ?? 0
    if (match[0].length > MAX_FILE_URI_LENGTH) {
      continue
    }
    const trimmed = trimTrailingProse(match[0])
    if (!trimmed) {
      continue
    }
    let link = toFileUriLink(trimmed, startIndex)
    // A final prose mark can also belong to the filename. Keep that reading for host checks.
    const finalChar = trimmed.at(-1) ?? ''
    if (guesses && isProseUrlTerminator(finalChar) && link?.pathText.endsWith(finalChar)) {
      const prose = toFileUriLink(trimmed.slice(0, -1), startIndex)
      if (prose && !prose.pathText.endsWith('/')) {
        guesses.push(link)
        link = prose
      }
    }
    if (link) {
      const position = links.length === 0 ? nodeFramePosition(lineText, link) : null
      links.push(position ? { ...link, ...position } : link)
    }
  }
  return links
}
