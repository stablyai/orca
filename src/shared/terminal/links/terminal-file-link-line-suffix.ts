import { parseLineColumn } from '../../file-links/file-link-location'
import { isPositiveSafeInteger } from '../../validation/positive-safe-integer'
import type { ParsedTerminalFileLink } from './terminal-links'
import { withFileLabelLocation } from './terminal-file-link-file-label-location'
import { withoutRspecExampleId } from './terminal-rspec-example-id'

// Python `File "path", line 42` (tracemalloc `lineno 42`); PyYAML `in "path", line 12, column 5`;
// Ansible `in 'path': line 12, column 5`; VCS `"path", 12:`;
// OCaml/Reason/Coq `..., characters 5-10` (counted from 0); Gradle `Build file 'path' line: 6`; others `"path":12:4`.
// OCaml spans lines as `lines 5-7`, opened at the first line; IBM XL writes a 1-based `line 12.5:` column.
// Erlang prints a raw stack frame as `{a,foo,1,[{file,"src/a.erl"},{line,12}]}`.
// Nu Html Checker prints `"file:/path":5.9-10.5:`, `:12-14:` or `:7.2:`, opened at the first line and column.
// Why the lookahead: in compact JSON (`{"src/a.ts":95,"b"`, `:87.5`, `:12e3}`) the number is a value, not a line.
const QUOTED_LINE_SUFFIX_REGEX =
  /["'](?:(?:, line(?:s|no)? | line: |: line )(\d+)(?:-\d+)?(?:\.(\d+))?(?:,? (?:col(?:umn)? (\d+)|characters (\d+))(?!\w))?|:(\d+)(?::(\d+))?(?=[:,]?(?:[\s;)\]}]|$))|:(\d+)(?:\.(\d+)(?:-\d+\.\d+)?|-\d+):(?=\s)|, (\d+):(?=\s|$)|\},\{line,(\d+)\})/y
// Why sticky lookbehind: it reads only the text just before the quote, not the whole prefix.
const JSON_KEY_OPEN_PREFIX_REGEX = /(?<=[{,]\s*)/y
const JSON_VALUE_AFTER_NUMBER_REGEX = /^\s*[,}]/

function oneBasedColumnDigits(zeroBasedDigits: string | undefined): string | undefined {
  return zeroBasedDigits === undefined ? undefined : String(Number(zeroBasedDigits) + 1)
}

// Apache httpd prints `Syntax error on line 12 of path` and gfortran runtime prints `At line 12 of file path`,
// naming the line before the path. Octave prints `near line 12 of file path` or
// `near line 12, column 5 in file path`, single-quoting the path in some warnings (`in file 'path'`).
// SQLite .read reports `Parse error near line 2 of query.sql`, `Runtime error near ...` or `Error near ...`,
// and macOS awk `syntax error at source line 3 source file a.awk` (`3 in function foo source file` inside one).
// BibTeX warns `--line 12 of file path` (errors `---line`).
// Why sticky lookbehind: it reads only the text just before the link, not the whole line prefix per link.
const LINE_BEFORE_PATH_PREFIX_REGEX =
  /(?<=(?:Syntax error on |(?:Parse error|Runtime error|Error) near )line (\d+) of |(?:At |near |--)line (\d+) of file '?|near line (\d+), column (\d+) in file '?|at source line (\d+)(?: in function \w+)? source file )/y

function withLineBeforePath(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  LINE_BEFORE_PATH_PREFIX_REGEX.lastIndex = link.startIndex
  const match = LINE_BEFORE_PATH_PREFIX_REGEX.exec(lineText)
  const location = parseLineColumn(match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[5], match?.[4])
  return location.line === null ? link : { ...link, ...location }
}

// Read Git and pip prefixes last so a path position such as src/foo.ts(9): still takes precedence.
const FALLBACK_LINE_PREFIX_REGEX =
  /(?<=fatal: bad config line (\d+) in file |\(from line (\d+) of )/y

function withFallbackPrefixLine(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  FALLBACK_LINE_PREFIX_REGEX.lastIndex = link.startIndex
  const match = FALLBACK_LINE_PREFIX_REGEX.exec(lineText)
  if (!match || (match[2] && lineText[link.endIndex] !== ')')) {
    return link
  }
  const location = parseLineColumn(match[1] ?? match[2], undefined)
  return location.line === null ? link : { ...link, ...location }
}

// Python's configparser pads single-digit line numbers in "While reading from 'path' [line  3]:".
const CONFIGPARSER_LINE_SUFFIX_REGEX = /(["']) \[line {1,2}(\d+)\]:/y

function withConfigParserLine(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  CONFIGPARSER_LINE_SUFFIX_REGEX.lastIndex = link.endIndex
  const match = CONFIGPARSER_LINE_SUFFIX_REGEX.exec(lineText)
  if (!match || !lineText.endsWith(`While reading from ${match[1]}`, link.startIndex)) {
    return link
  }
  const location = parseLineColumn(match[2], undefined)
  return location.line === null ? link : { ...link, ...location }
}

function withQuotedLineSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  QUOTED_LINE_SUFFIX_REGEX.lastIndex = link.endIndex
  const match = QUOTED_LINE_SUFFIX_REGEX.exec(lineText)
  if (!match) {
    return link
  }
  const location = parseLineColumn(
    match[1] ?? match[5] ?? match[7] ?? match[9] ?? match[10],
    match[2] ?? match[3] ?? oneBasedColumnDigits(match[4]) ?? match[6] ?? match[8]
  )
  if (location.line === null) {
    return link
  }
  // Why: spaced JSON (`{"src/a.ts":95, "dist/b.js":4}`) has a single `:number` after `{` or `,`, not a file line.
  JSON_KEY_OPEN_PREFIX_REGEX.lastIndex = Math.max(0, link.startIndex - 1)
  if (
    match[5] !== undefined &&
    location.column === null &&
    JSON_KEY_OPEN_PREFIX_REGEX.test(lineText) &&
    JSON_VALUE_AFTER_NUMBER_REGEX.test(lineText.slice(QUOTED_LINE_SUFFIX_REGEX.lastIndex))
  ) {
    return link
  }
  return { ...link, ...location }
}

// Odin prints `path(line:column)`. The path scanner keeps `(line` of an unspaced path and reads `:column` as the line.
const ODIN_PATH_REGEX = /\.odin$/i
const ODIN_LINE_SWALLOWED_REGEX = /(?<=\.odin)\(\d+$/i
const ODIN_LOCATION_SUFFIX_REGEX = /\((\d+):(\d+)\)/y

function withOdinLocationSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  const swallowed = ODIN_LINE_SWALLOWED_REGEX.exec(link.pathText)
  if (!swallowed && (link.line !== null || !ODIN_PATH_REGEX.test(link.pathText))) {
    return link
  }
  const pathText = swallowed ? link.pathText.slice(0, swallowed.index) : link.pathText
  const endIndex = swallowed ? link.startIndex + pathText.length : link.endIndex
  ODIN_LOCATION_SUFFIX_REGEX.lastIndex = endIndex
  const match = ODIN_LOCATION_SUFFIX_REGEX.exec(lineText)
  const location = parseLineColumn(match?.[1], match?.[2])
  if (location.line === null) {
    return link
  }
  return {
    ...link,
    ...location,
    pathText,
    endIndex,
    displayText: link.displayText.slice(0, endIndex - link.startIndex)
  }
}

// TSLint's verbose formatter prints `path[line, column]: message`. Brackets are valid path characters, so the path
// scanner keeps `[line` (`app/[slug]/page.tsx[3`); read from the bracket and require `]:`.
const BRACKET_LINE_SWALLOWED_REGEX = /\[\d+$/
const BRACKET_LINE_SUFFIX_REGEX = /\[(\d+), (\d+)\]:/y

// .NET prints `Program.cs:line 12`, bash `a.sh: line 12`, Perl `a.pl line 12`, PHP `a.php on line 12`,
// irb `a.rb @ line 12 :`,
// JSHint `a.js: line 12, col 5`; Maven's javac prints `Foo.java:[12,5]`, SpotBugs `Foo.java:[lines 12-14]`
// and kotlinc `A.kt: (12, 5)` (as VS Code reads); webpack `ERROR in ./a.js 12:5-9` and Rollup `src/a.js (12:5)`
// count the column from 0, so webpack's is skipped and Rollup's is shifted. Groovy prints `script.groovy: 5: message`,
// fish `x.fish (line 12): message` and MATLAB `File: a.m Line: 3 Column: 5`. Black before 26.10 prints
// `path: Cannot parse: 12:5: <source>`, `path: Cannot parse for target version Python 3.11: 12:5: <source>`, from 26.5
// `path: Cannot parse: 12:5` ending the line, and blackd `cannot parse: 12:5`, all with a 0-based column; 26.10 and
// later print `path:12:5`, which the path scanner already reads.
const TOOL_LINE_SUFFIX_REGEX =
  /(?:: ?| on | @ | )line (\d+)(?:,? col(?:umn)? (\d+))?(?!\w)|:\[(?:lines? )?(\d+)(?:,(\d+)|-\d+)?\]|: \((\d+), (\d+)\)| (\d+):\d+(?=[-\s]|$)|: (\d+)(?=:\s)| \((\d+):(\d+)\)| \(line (\d+)\):| Line: (\d+) Column: (\d+)(?!\w)|: [Cc]annot parse(?: for target version Python \d+\.\d+)?: (\d+):(\d+)(?=:|$)/my
const LINE_WORD = ':line'

function withToolLineSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  // Why: growing a spaced path (`C:\My App\a.cs:line 12`) takes `:line` into its last word.
  const swallowed = link.pathText.endsWith(LINE_WORD) ? LINE_WORD.length : 0
  TOOL_LINE_SUFFIX_REGEX.lastIndex = link.endIndex - swallowed
  const match = TOOL_LINE_SUFFIX_REGEX.exec(lineText)
  const location = parseLineColumn(
    match?.[1] ??
      match?.[3] ??
      match?.[5] ??
      match?.[7] ??
      match?.[8] ??
      match?.[9] ??
      match?.[11] ??
      match?.[12] ??
      match?.[14],
    match?.[2] ??
      match?.[4] ??
      match?.[6] ??
      match?.[13] ??
      oneBasedColumnDigits(match?.[10] ?? match?.[15])
  )
  return location.line === null ? link : { ...withoutPathSuffix(link, swallowed), ...location }
}

function withoutPathSuffix(link: ParsedTerminalFileLink, length: number): ParsedTerminalFileLink {
  return {
    ...link,
    pathText: link.pathText.slice(0, link.pathText.length - length),
    endIndex: link.endIndex - length,
    displayText: link.displayText.slice(0, link.displayText.length - length)
  }
}

// MSBuild/MSVC/dotnet print `path(l):`, `path(l,c):`, and MSBuild ranges `(l-L)`, `(l,c-C)`, `(l-L,c)` or
// `(l,c,L,C)`, opened at their start; VB/Bicep `) :`, Nim/FreePascal `) Error:`, GHC `:(l,c)-(l,c)`, pdb
// `path(l)func()`. The path scanner may keep `(line`, `(line-line` or pdb's `(line)func(` or `(line)func()-`, so
// read from the paren and require the anchor these tools print.
// Cadence Xcelium prints `(path,l|c):`.
// Catch2 built with MSVC prints `path(l)` alone above each failing test, Qt Test on Linux and macOS prints
// `Loc: [path(l)]`, and ts-loader ends `[tsl] ERROR in path(l,c)` there; a line ending anchors them only after an
// extension, as `Photos(3)` can be a folder.
const PAREN_LINE_SWALLOWED_REGEX = /\(\d+(?:-\d+)?(?:\)[A-Za-z_]\w*\((?:\)-?)?)?$/
const PAREN_LINE_SUFFIX_REGEX =
  /:?\((\d+)(?:-\d+)?(?:, ?(\d+)(?:-\d+|,\d+,\d+)?)?\)(?: ?:| (?=[A-Z][a-z]+:)|-\(\d+,\d+\)|(?=(?:[A-Za-z_]\w*|<\w+>)\(\))|(?<=\.[A-Za-z][\w+]*\(\d+(?:, ?\d+)?\))(?=\]?\s*$))|,(\d+)\|(\d+)\):/my

// Windows Script Host (`cscript`) prints `path(line, column) Source: message`, where the source is any text a script or
// component sets (`Microsoft VBScript runtime error`, `(null)`), so the script extension anchors it.
const SCRIPT_HOST_LINE_SUFFIX_REGEX = /(?<=\.(?:vb[es]|jse?|ws[cf]))\((\d+), (\d+)\)(?= \S)/iy

// Nim stack traces print `path(line)   proc`, padded with spaces, and its compiler prints
// `path(line, column) template/generic instantiation from here`. The text is any proc name or expression, so the Nim
// extension anchors it.
const NIM_LINE_SUFFIX_REGEX = /(?<=\.nim(?:s|ble)?)\((\d+)(?:, (\d+))?\)(?= +\S)/iy

// Simplified Chinese .NET Framework prints `位置 path:行号 12` and Windows PowerShell `在 f、path 中: 第 12 行`.
const ZH_CN_LINE_SWALLOWED_REGEX = /:行号$/
const ZH_CN_LINE_SUFFIX_REGEX = /(?::行号 | 中: 第 (?=\d+ 行))(\d+)(?!\w)/y

function withEnclosedLineSuffix(
  link: ParsedTerminalFileLink,
  lineText: string,
  swallowedRegex: RegExp,
  suffixRegex: RegExp
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  const swallowed = swallowedRegex.exec(link.pathText)?.[0].length ?? 0
  suffixRegex.lastIndex = link.endIndex - swallowed
  const match = suffixRegex.exec(lineText)
  const location = parseLineColumn(match?.[1] ?? match?.[3], match?.[2] ?? match?.[4])
  return location.line === null ? link : { ...withoutPathSuffix(link, swallowed), ...location }
}

// Babel prints `SyntaxError: path: <message> (<line>:<col>)` with a 0-based column; Prettier prints
// `path: SyntaxError: <message> (<line>:<col>)` with a 1-based one. Only a location ending the line counts, so
// prose that merely mentions a range is not read as one.
const LINE_END_LOCATION_REGEX = /\((\d+):(\d+)\)\s*$/
const MESSAGE_SEPARATOR = ': '
const PRETTIER_MESSAGE_SEPARATOR = ': SyntaxError: '

type LineEndLocation = {
  lineStartIndex: number
  lineDigits: string
  columnDigits: string
}

// Why once per line: rescanning to the line end for every link is quadratic on long lines of `path: ` pairs.
function readLineEndLocation(lineText: string): LineEndLocation | null {
  const match = LINE_END_LOCATION_REGEX.exec(lineText)
  if (!match) {
    return null
  }
  return {
    lineStartIndex: lineText.lastIndexOf('\n', match.index) + 1,
    lineDigits: match[1],
    columnDigits: match[2]
  }
}

function withMessageLocationSuffix(
  link: ParsedTerminalFileLink,
  lineText: string,
  lineEnd: LineEndLocation | null
): ParsedTerminalFileLink {
  if (
    link.line !== null ||
    !lineEnd ||
    link.endIndex < lineEnd.lineStartIndex ||
    !lineText.startsWith(MESSAGE_SEPARATOR, link.endIndex)
  ) {
    return link
  }
  const isPrettierError = lineText.startsWith(PRETTIER_MESSAGE_SEPARATOR, link.endIndex)
  const location = parseLineColumn(
    lineEnd.lineDigits,
    isPrettierError ? lineEnd.columnDigits : oneBasedColumnDigits(lineEnd.columnDigits)
  )
  return location.line === null ? link : { ...link, ...location }
}

// rustdoc names a doc test `path - Item::path (line 12)`, or `path - (line 12)` for crate docs, and strips spaces from
// the item path; libtest prints the name in `test NAME ... FAILED`, the failures list and `---- NAME stdout ----`.
const RUST_DOCTEST_LINE_SUFFIX_REGEX = / - (?:\S+ )?\(line (\d+)\)/y

function withRustDoctestLine(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  RUST_DOCTEST_LINE_SUFFIX_REGEX.lastIndex = link.endIndex
  const location = parseLineColumn(RUST_DOCTEST_LINE_SUFFIX_REGEX.exec(lineText)?.[1], undefined)
  return location.line === null ? link : { ...link, ...location }
}

// R prints a source reference as `path#line`: `traceback()` frames (`2: g() at a.R#12`), sourced errors
// (`Error in g() (from a.R#12) : message`) and the browser (`debug at a.R#12: expr`). Why the extension check:
// elsewhere `#12` after a path is an issue number or an anchor.
const R_PATH_REGEX = /\.r$/i
const R_SRCREF_LINE_SUFFIX_REGEX = /#(\d+)(?![\p{L}\p{N}_#])/uy

function withRSourceReferenceLine(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null || !R_PATH_REGEX.test(link.pathText)) {
    return link
  }
  R_SRCREF_LINE_SUFFIX_REGEX.lastIndex = link.endIndex
  const location = parseLineColumn(R_SRCREF_LINE_SUFFIX_REGEX.exec(lineText)?.[1], undefined)
  return location.line === null ? link : { ...link, ...location }
}

// NAG prints `Error: path, line 12: message`; PGI and NVIDIA HPC print `message (path: 12)`.
const FORTRAN_LINE_SUFFIX_REGEX = /, line (\d+)(?!\w)|: (\d+)\)/y

function withFortranLine(link: ParsedTerminalFileLink, lineText: string): ParsedTerminalFileLink {
  if (link.line !== null || !FORTRAN_PATH_REGEX.test(link.pathText)) {
    return link
  }
  FORTRAN_LINE_SUFFIX_REGEX.lastIndex = link.endIndex
  const match = FORTRAN_LINE_SUFFIX_REGEX.exec(lineText)
  const location = parseLineColumn(match?.[1] ?? match?.[2], undefined)
  return location.line === null ? link : { ...link, ...location }
}

// Haxe prints `path:12: characters 5-10` (or `character 5`) and PowerShell `path:12 char:5`; Agda prints
// `path:12.5-10` (before 2.8, `path:12,5-10`), Vala, Bison and SML/NJ only `path:12.5-14`. All count from 1; the
// path scanner already read the line. Why the comma is Agda's alone: elsewhere `a.ts:12,15` names two lines.
const TRAILING_COLUMN_SUFFIX_REGEX = /(?:: characters? | char:)(\d+)(?!\w)/y
// Simplified Chinese Windows PowerShell prints `所在位置 path:12 字符: 5`. Match both labels to avoid prose.
const ZH_CN_POWERSHELL_COLUMN_SUFFIX_REGEX = / 字符: (\d+)(?=\s|$)/y
const AGDA_COLUMN_SUFFIX_REGEX = /[.,](\d+)(?!\w)/y
const AGDA_PATH_REGEX = /\.(?:agda|lagda(?:\.(?:md|tex|rst|org|tree|typ))?)$/
const DOT_COLUMN_SUFFIX_REGEX = /\.(\d+)(?!\w)/y
const DOT_COLUMN_PATH_REGEX = /\.(?:vala|ypp|yy|y|sml|sig|fun)$/

// Dart Sass ends with `path 12:3  root stylesheet`; its column counts from 1, unlike webpack's 0-based range.
const STYLESHEET_PATH_REGEX = /\.(?:s[ac]ss|css)$/
const STYLESHEET_COLUMN_SUFFIX_REGEX = / \d+:(\d+)(?=  +\S)/y

// gfortran before 5.0 prints `path:12.4:` (a second locus on the line adds `-15`) with the column counted
// from 0, and no column at the first character; later versions use the colon form the path scanner already reads.
const FORTRAN_PATH_REGEX = /\.(?:f|for|f90|f95|f03|f08|fpp|ftn)$/i
const FORTRAN_COLUMN_SUFFIX_REGEX = /\.(\d+)(?:-\d+)?:/y

function readColumnSuffix(regex: RegExp, lineText: string, index: number): number | null {
  regex.lastIndex = index
  const column = Number(regex.exec(lineText)?.[1])
  return isPositiveSafeInteger(column) ? column : null
}

export function readFortranColumnSuffix(
  pathText: string,
  lineText: string,
  index: number
): number | null {
  if (!FORTRAN_PATH_REGEX.test(pathText)) {
    return null
  }
  const zeroBasedColumn = readColumnSuffix(FORTRAN_COLUMN_SUFFIX_REGEX, lineText, index)
  return zeroBasedColumn === null ? null : zeroBasedColumn + 1
}

function readPathColumnSuffix(pathText: string, lineText: string, index: number): number | null {
  const fortranColumn = readFortranColumnSuffix(pathText, lineText, index)
  if (fortranColumn !== null) {
    return fortranColumn
  }
  const columnRegex = AGDA_PATH_REGEX.test(pathText)
    ? AGDA_COLUMN_SUFFIX_REGEX
    : STYLESHEET_PATH_REGEX.test(pathText)
      ? STYLESHEET_COLUMN_SUFFIX_REGEX
      : DOT_COLUMN_PATH_REGEX.test(pathText)
        ? DOT_COLUMN_SUFFIX_REGEX
        : null
  return (
    (columnRegex && readColumnSuffix(columnRegex, lineText, index)) ??
    readColumnSuffix(TRAILING_COLUMN_SUFFIX_REGEX, lineText, index)
  )
}

function withTrailingColumnSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line === null || link.column !== null) {
    return link
  }
  const column =
    readPathColumnSuffix(link.pathText, lineText, link.endIndex) ??
    (lineText.endsWith('所在位置 ', link.startIndex)
      ? readColumnSuffix(ZH_CN_POWERSHELL_COLUMN_SUFFIX_REGEX, lineText, link.endIndex)
      : null)
  return column === null ? link : { ...link, column }
}

// Why: `\` before a quote is an escaped quote (`\"src/a.py\", line 12`), not a folder's separator.
const FOLDER_PATH_END_PATTERN = /^(?:\/|\\(?!["']))/

function isWrittenAsFolder(
  { pathText, endIndex }: ParsedTerminalFileLink,
  lineText: string
): boolean {
  return FOLDER_PATH_END_PATTERN.test(pathText.slice(-1) + lineText.charAt(endIndex))
}

/** Reads the line and column a tool prints before or after a link path in `lineText`, when the path itself carried none. */
export function createTerminalLineSuffixReader(
  lineText: string
): (link: ParsedTerminalFileLink) => ParsedTerminalFileLink {
  const lineEnd = readLineEndLocation(lineText)
  return (link) => {
    if (isWrittenAsFolder(link, lineText)) {
      return link
    }
    let resolved = withoutRspecExampleId(link, lineText)
    resolved = withOdinLocationSuffix(resolved, lineText)
    resolved = withLineBeforePath(resolved, lineText)
    resolved = withQuotedLineSuffix(resolved, lineText)
    resolved = withEnclosedLineSuffix(
      resolved,
      lineText,
      BRACKET_LINE_SWALLOWED_REGEX,
      BRACKET_LINE_SUFFIX_REGEX
    )
    resolved = withEnclosedLineSuffix(
      resolved,
      lineText,
      PAREN_LINE_SWALLOWED_REGEX,
      PAREN_LINE_SUFFIX_REGEX
    )
    resolved = withEnclosedLineSuffix(
      resolved,
      lineText,
      PAREN_LINE_SWALLOWED_REGEX,
      SCRIPT_HOST_LINE_SUFFIX_REGEX
    )
    resolved = withEnclosedLineSuffix(
      resolved,
      lineText,
      PAREN_LINE_SWALLOWED_REGEX,
      NIM_LINE_SUFFIX_REGEX
    )
    resolved = withEnclosedLineSuffix(
      resolved,
      lineText,
      ZH_CN_LINE_SWALLOWED_REGEX,
      ZH_CN_LINE_SUFFIX_REGEX
    )
    resolved = withToolLineSuffix(resolved, lineText)
    resolved = withFileLabelLocation(resolved, lineText)
    resolved = withMessageLocationSuffix(resolved, lineText, lineEnd)
    resolved = withRustDoctestLine(resolved, lineText)
    resolved = withFortranLine(resolved, lineText)
    resolved = withRSourceReferenceLine(resolved, lineText)
    resolved = withTrailingColumnSuffix(resolved, lineText)
    resolved = withConfigParserLine(resolved, lineText)
    return withFallbackPrefixLine(resolved, lineText)
  }
}
