import { parseLineColumn } from '../../file-links/file-link-location'
import type { ParsedTerminalFileLink } from './terminal-links'

// Puppet prints `(file: <path>, line: <line>[, column: <column>])`; the labels follow the path.
const PUPPET_FILE_PREFIX = '(file: '
const PUPPET_LOCATION_SUFFIX_REGEX = /, line: (\d+)(?:, column: (\d+))?\)/y
// Tcl appends `(file "path" line 12)` to a failing command; only that label names the script.
const TCL_FILE_PREFIX = '(file "'
const TCL_LINE_SUFFIX_REGEX = /" line (\d+)\)/y
// gdb breakpoints and BSD/MSVC assert print `file a.c, line 12.`
const FILE_PREFIX = 'file '
const FILE_LINE_SUFFIX_REGEX = /, line (\d+)(?!\w)/y

function withLocationInFileLabel(
  link: ParsedTerminalFileLink,
  lineText: string,
  prefix: string,
  suffixRegex: RegExp,
  requiresDelimiter = false
): ParsedTerminalFileLink {
  if (link.line !== null || !lineText.endsWith(prefix, link.startIndex)) {
    return link
  }
  if (requiresDelimiter && !isFileLabelStart(lineText, link.startIndex - prefix.length)) {
    return link
  }
  suffixRegex.lastIndex = link.endIndex
  const match = suffixRegex.exec(lineText)
  const location = parseLineColumn(match?.[1], match?.[2])
  return location.line === null ? link : { ...link, ...location }
}

// gdb prints `0x1155: file a.c` and assert prints `..., file a.c`; prose can end in any word containing `file`.
function isFileLabelStart(lineText: string, prefixIndex: number): boolean {
  let index = prefixIndex - 1
  while (index >= 0 && /\s/.test(lineText[index])) {
    index -= 1
  }
  return index < 0 || lineText[index] === ':' || lineText[index] === ','
}

/** Reads the line (and column) a tool prints in a `file` label around the link path. */
export function withFileLabelLocation(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  let resolved = withLocationInFileLabel(
    link,
    lineText,
    PUPPET_FILE_PREFIX,
    PUPPET_LOCATION_SUFFIX_REGEX
  )
  resolved = withLocationInFileLabel(resolved, lineText, TCL_FILE_PREFIX, TCL_LINE_SUFFIX_REGEX)
  return withLocationInFileLabel(resolved, lineText, FILE_PREFIX, FILE_LINE_SUFFIX_REGEX, true)
}
