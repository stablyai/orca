import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { isKnownExtensionlessFilename } from '../../file-links/extensionless-filenames'
import type { ParsedTerminalFileLink } from './terminal-links'
import { isPositiveSafeInteger } from '../../validation/positive-safe-integer'

// Why: `grep -n -C`, `git grep -n -C` and piped `rg -n -C` print context lines as `path-LINE-text`
// (match lines are `path:LINE:text`). `-` is a path character, so the line number is read as part of the name.
// The lookahead consumes only the leading `-`, so `a.ts-1-2-x` yields both the `-1-` and `-2-` splits.
const GREP_CONTEXT_LINE_REGEX = /-(?=(\d+)-)/g
const FILENAME_END = /[\p{L}\p{N}_+]$/u
const MAX_GREP_CONTEXT_READINGS = 4
const MAX_GREP_CONTEXT_CANDIDATES = 32

// Only the last component counts. A dotted parent alone doesn't make a word a file name.
function looksLikeGrepFile(pathText: string): boolean {
  if (!FILENAME_END.test(pathText)) {
    return false
  }
  // Terminal output may use either separator, regardless of the machine running Orca.
  const name = getRuntimePathBasename(pathText, 'windows')
  return name.includes('.') || isKnownExtensionlessFilename(name)
}

/**
 * Each `path` + line a grep context line word could split into.
 * Why several: a name may itself hold `-12-` (`a.ts-12-b.ts-11-x`); the host keeps the longest that exists.
 */
export function readGrepContextLineLinks(pathWord: string): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = []
  let candidates = 0
  for (const match of pathWord.matchAll(GREP_CONTEXT_LINE_REGEX)) {
    if (++candidates > MAX_GREP_CONTEXT_CANDIDATES) {
      break
    }
    const pathEnd = match.index
    const lineDigits = match[1]
    const line = Number(lineDigits)
    const pathText = pathWord.slice(0, pathEnd)
    if (!isPositiveSafeInteger(line) || !looksLikeGrepFile(pathText)) {
      continue
    }
    const endIndex = pathEnd + 1 + lineDigits.length
    links.push({
      pathText,
      line,
      column: null,
      startIndex: 0,
      endIndex,
      displayText: pathWord.slice(0, endIndex)
    })
    if (links.length === MAX_GREP_CONTEXT_READINGS) {
      break
    }
  }
  return links
}
