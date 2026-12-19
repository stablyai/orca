import { parseLineColumn } from '../../file-links/file-link-location'
import type { ParsedTerminalFileLink } from './terminal-links'

// Puppet prints `(file: <path>, line: <line>[, column: <column>])`; the labels follow the path.
const PUPPET_FILE_PREFIX = '(file: '
const PUPPET_LOCATION_SUFFIX_REGEX = /, line: (\d+)(?:, column: (\d+))?\)/y
// Tcl appends `(file "path" line 12)` to a failing command; only that label names the script.
const TCL_FILE_PREFIX = '(file "'
const TCL_LINE_SUFFIX_REGEX = /" line (\d+)\)/y
// Python py_compile reports indentation errors as "(app.py, line 2)".
const PYTHON_LINE_SUFFIX_REGEX = /, line (\d+)\)/y
// gdb breakpoints and BSD/MSVC assert print `file a.c, line 12.`
const FILE_PREFIX = 'file '
const FILE_LINE_SUFFIX_REGEX = /, line (\d+)(?!\w)/y
// Erlang's shell, escript and EUnit print `in function a:foo/1 (src/a.erl, line 12)`.
// Why the extension check: `(notes.txt, line 3)` in prose is not a stack frame.
const ERLANG_FILE_PREFIX = '('
const ERLANG_PATH_REGEX = /\.(?:erl|hrl|escript)$/i
const ERLANG_LINE_SUFFIX_REGEX = /, line (\d+)\)/y

function withLocationInFileLabel(
  link: ParsedTerminalFileLink,
  lineText: string,
  prefix: string,
  suffixRegex: RegExp
): ParsedTerminalFileLink {
  if (link.line !== null || !lineText.endsWith(prefix, link.startIndex)) {
    return link
  }
  suffixRegex.lastIndex = link.endIndex
  const match = suffixRegex.exec(lineText)
  const location = parseLineColumn(match?.[1], match?.[2])
  return location.line === null ? link : { ...link, ...location }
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
  if (ERLANG_PATH_REGEX.test(link.pathText)) {
    resolved = withLocationInFileLabel(
      resolved,
      lineText,
      ERLANG_FILE_PREFIX,
      ERLANG_LINE_SUFFIX_REGEX
    )
  }
  if (/\.pyw?$/i.test(link.pathText)) {
    resolved = withLocationInFileLabel(resolved, lineText, '(', PYTHON_LINE_SUFFIX_REGEX)
  }
  // `profile a.c, line 3` ends in `file ` without being a `file` label.
  const charBeforeLabel = lineText[link.startIndex - FILE_PREFIX.length - 1] ?? ''
  return /\w/.test(charBeforeLabel)
    ? resolved
    : withLocationInFileLabel(resolved, lineText, FILE_PREFIX, FILE_LINE_SUFFIX_REGEX)
}
