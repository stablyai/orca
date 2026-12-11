import { isKnownExtensionlessFilename } from '../../file-links/extensionless-filenames'
import {
  detectTerminalFileLinkRanges,
  terminalFileLinkRangesOverlap,
  toParsedTerminalFileLink,
  trimGluedNonAsciiProse
} from './terminal-file-link-detection-ranges'
import type { ParsedTerminalFileLink, TerminalFileLinkReadings } from './terminal-links'

// Match VS Code separators except colon, which belongs to the existing line/column suffix parser.
const WORD_TOKEN_REGEX = /[^\s()[\]{}'",;<>|`]+/g

const BARE_FILENAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/
const MAX_BARE_FILENAME_TOKEN_LENGTH = 120

function looksLikeFilename(token: string): boolean {
  if (token.length < 2 || token.length > 100) {
    return false
  }
  if (!BARE_FILENAME_PATTERN.test(token)) {
    return false
  }
  if (/^\d+$/.test(token)) {
    return false
  }
  if (token.includes('.')) {
    return !/^\.+$/.test(token)
  }
  return isKnownExtensionlessFilename(token)
}

// Reject obvious prose before filesystem probes while retaining common extensionless project filenames.
export function detectBareFilenameLinks(
  lineText: string,
  claimedRanges: readonly [number, number][]
): TerminalFileLinkReadings {
  const links: ParsedTerminalFileLink[] = []
  const guesses: ParsedTerminalFileLink[] = []
  for (const range of detectTerminalFileLinkRanges(lineText, WORD_TOKEN_REGEX)) {
    if (terminalFileLinkRangesOverlap(range, claimedRanges)) {
      continue
    }
    // Bound bare-file candidates before parsing; unbroken terminal blobs must not block hover interaction.
    if (range.text.length > MAX_BARE_FILENAME_TOKEN_LENGTH) {
      continue
    }
    const unglued = trimGluedNonAsciiProse(range)
    const link = toParsedTerminalFileLink(unglued ?? range)
    if (!link || !looksLikeFilename(link.pathText)) {
      continue
    }
    // Why a guess: `console.log를` is usually prose, so only the host's existence check may make it a link.
    const readings = unglued ? guesses : links
    readings.push(link)
  }
  return { links, guesses }
}
