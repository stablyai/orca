import {
  oneBasedColumnDigits,
  parseLineColumn,
  type LineHashLocation
} from '../../file-links/file-link-location'
import type { ParsedTerminalFileLink } from './terminal-links'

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

// V8, tomllib and Python json count columns from 1, tomlkit (Poetry's `at line 9 col 0`) from 0.
const PARSER_LOCATION_REGEX =
  /(?: JSON at position \d+ \(line (\d+) column (\d+)\)| \(at line (\d+), column (\d+)\)|: line (\d+) column (\d+) \(char \d+\)| at line (\d+) col (\d+))\)?$/
const PATH_BEFORE_MESSAGE_REGEX = /["']?: /y
// Babel prints `src/a.js: package.json: <message>` when a plugin reads a broken file, so only the last one counts.
// An error class (`json.decoder.JSONDecodeError: `) is no filename.
const LAST_PATH_BEFORE_MESSAGE_REGEX =
  /^.*(?:[/\\][^\s/\\:"']*|\.(?!\w*Error\b)[A-Za-z]\w*)(?=["']?: )/s

type ParserLocation = LineHashLocation & { textBefore: string; lastPathEndIndex: number }

function readParserLocation(lineText: string): ParserLocation | null {
  const text = lineText.trimEnd()
  const lineStartIndex = text.lastIndexOf('\n') + 1
  const match = PARSER_LOCATION_REGEX.exec(text.slice(lineStartIndex))
  if (!match) {
    return null
  }
  const textBefore = text.slice(0, lineStartIndex + match.index)
  const lastPath = LAST_PATH_BEFORE_MESSAGE_REGEX.exec(textBefore)?.[0] ?? ''
  return {
    ...parseLineColumn(
      match[1] ?? match[3] ?? match[5] ?? match[7],
      match[2] ?? match[4] ?? match[6] ?? oneBasedColumnDigits(match[8])
    ),
    textBefore,
    lastPathEndIndex: Math.max(lineStartIndex, lastPath.length)
  }
}

function withParserLocation(
  link: ParsedTerminalFileLink,
  { textBefore, lastPathEndIndex, line, column }: ParserLocation
): ParsedTerminalFileLink {
  if (link.line !== null || link.endIndex < lastPathEndIndex) {
    return link
  }
  PATH_BEFORE_MESSAGE_REGEX.lastIndex = link.endIndex
  return PATH_BEFORE_MESSAGE_REGEX.test(textBefore) ? { ...link, line, column } : link
}

/** Reads the location that ends a line of text, for the path its message names. */
export function createLineEndLocationReader(
  lineText: string
): (link: ParsedTerminalFileLink) => ParsedTerminalFileLink {
  const lineEnd = readLineEndLocation(lineText)
  const parserLocation = lineEnd ? null : readParserLocation(lineText)
  return (link) =>
    parserLocation
      ? withParserLocation(link, parserLocation)
      : withMessageLocationSuffix(link, lineText, lineEnd)
}
