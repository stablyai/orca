import { parseLineColumn } from '../../file-links/file-link-location'
import { isPositiveSafeInteger } from '../../validation/positive-safe-integer'
import type { ParsedTerminalFileLink } from './terminal-links'

// Python `File "path", line 42`; PyYAML `in "path", line 12, column 5`; OCaml/Reason/Coq `..., characters 5-10`
// (counted from 0); Gradle `Build file 'path' line: 6`; others `"path":12:4`.
// Why the lookahead: in compact JSON (`{"src/a.ts":95,"b"`, `:87.5`, `:12e3}`) the number is a value, not a line.
const QUOTED_LINE_SUFFIX_REGEX =
  /["'](?:(?:, line | line: )(\d+)(?:,? (?:col(?:umn)? (\d+)|characters (\d+))(?!\w))?|:(\d+)(?::(\d+))?(?=[:,]?(?:[\s;)\]}]|$)))/y
const JSON_KEY_OPEN_PREFIX_REGEX = /[{,]\s*$/
const JSON_VALUE_AFTER_NUMBER_REGEX = /^\s*[,}]/

function oneBasedColumnDigits(zeroBasedDigits: string | undefined): string | undefined {
  return zeroBasedDigits === undefined ? undefined : String(Number(zeroBasedDigits) + 1)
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
    match[1] ?? match[4],
    match[2] ?? oneBasedColumnDigits(match[3]) ?? match[5]
  )
  if (location.line === null) {
    return link
  }
  // Why: spaced JSON (`{"src/a.ts":95, "dist/b.js":4}`) has a single `:number` after `{` or `,`, not a file line.
  if (
    match[4] !== undefined &&
    location.column === null &&
    JSON_KEY_OPEN_PREFIX_REGEX.test(lineText.slice(0, Math.max(0, link.startIndex - 1))) &&
    JSON_VALUE_AFTER_NUMBER_REGEX.test(lineText.slice(QUOTED_LINE_SUFFIX_REGEX.lastIndex))
  ) {
    return link
  }
  return { ...link, ...location }
}

// .NET prints `Program.cs:line 12`, bash `a.sh: line 12`, Perl `a.pl line 12`, PHP `a.php on line 12`,
// JSHint `a.js: line 12, col 5`; Maven's javac prints `Foo.java:[12,5]` and kotlinc `A.kt: (12, 5)`
// (as VS Code reads); webpack `ERROR in ./a.js 12:5-9` and Rollup `src/a.js (12:5)` count the column from 0,
// so webpack's is skipped and Rollup's is shifted. Groovy prints `script.groovy: 5: message` and fish
// `x.fish (line 12): message`.
const TOOL_LINE_SUFFIX_REGEX =
  /(?:: ?| on | )line (\d+)(?:,? col(?:umn)? (\d+))?(?!\w)|:\[(\d+)(?:,(\d+))?\]|: \((\d+), (\d+)\)| (\d+):\d+(?=[-\s]|$)|: (\d+)(?=:\s)| \((\d+):(\d+)\)| \(line (\d+)\):/y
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
    match?.[1] ?? match?.[3] ?? match?.[5] ?? match?.[7] ?? match?.[8] ?? match?.[9] ?? match?.[11],
    match?.[2] ?? match?.[4] ?? match?.[6] ?? oneBasedColumnDigits(match?.[10])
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

// MSVC, MSBuild and dotnet build print `path(line,col):`; VB and Bicep `path(line,col) : error`; Nim
// `path(line, col) Error:`, FreePascal `path(line,col) Error:`, and GHC a multi-line span as
// `path:(line,col)-(line,col)`. The path scanner may keep `(line` (it stops before `,` or `)`), so read
// from the paren and require the `):`, `) :`, `) Severity:` or `)-(line,col)` these tools always print.
const PAREN_LINE_SWALLOWED_REGEX = /\(\d+$/
const PAREN_LINE_SUFFIX_REGEX = /:?\((\d+)(?:, ?(\d+))?\)(?: ?:| (?=[A-Z][a-z]+:)|-\(\d+,\d+\))/y

function withParenLineSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  const swallowed = PAREN_LINE_SWALLOWED_REGEX.exec(link.pathText)?.[0].length ?? 0
  PAREN_LINE_SUFFIX_REGEX.lastIndex = link.endIndex - swallowed
  const match = PAREN_LINE_SUFFIX_REGEX.exec(lineText)
  const location = parseLineColumn(match?.[1], match?.[2])
  return location.line === null ? link : { ...withoutPathSuffix(link, swallowed), ...location }
}

// Haxe prints `path:12: characters 5-10` (or `character 5`) and PowerShell `path:12 char:5`, both counted from 1;
// the path scanner already read the line.
const TRAILING_COLUMN_SUFFIX_REGEX = /(?:: characters? | char:)(\d+)(?!\w)/y

function withTrailingColumnSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line === null || link.column !== null) {
    return link
  }
  TRAILING_COLUMN_SUFFIX_REGEX.lastIndex = link.endIndex
  const column = Number(TRAILING_COLUMN_SUFFIX_REGEX.exec(lineText)?.[1])
  return isPositiveSafeInteger(column) ? { ...link, column } : link
}

/** Read the line and column a tool prints right after a link path, when the path itself carried none. */
export function withTerminalLineSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  return withTrailingColumnSuffix(
    withToolLineSuffix(
      withParenLineSuffix(withQuotedLineSuffix(link, lineText), lineText),
      lineText
    ),
    lineText
  )
}
