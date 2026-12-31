import { isPositiveSafeInteger } from '../validation/positive-safe-integer'
import { isKnownExtensionlessFilename } from './extensionless-filenames'

export type ParsedFileLinkLocation = {
  pathText: string
  line: number | null
  column: number | null
}

export type LineHashLocation = { line: number | null; column: number | null }

function parsePosition(digits: string | undefined): number | null {
  const position = Number(digits)
  return isPositiveSafeInteger(position) ? position : null
}

/** Editors take 1-based positions, so a 0 (or overflowing) line or column reads as absent. */
export function parseLineColumn(
  lineDigits: string | undefined,
  columnDigits: string | undefined
): LineHashLocation {
  const line = parsePosition(lineDigits)
  return { line, column: line === null ? null : parsePosition(columnDigits) }
}

export function oneBasedColumnDigits(zeroBasedDigits: string | undefined): string | undefined {
  return zeroBasedDigits === undefined ? undefined : String(Number(zeroBasedDigits) + 1)
}

/**
 * Where a file link's fragment starts, or -1. Agents leave a `#` in a name as it is (`/src/C#/App.cs`),
 * so one with more of a path after it, or nothing, counts only right after a file name.
 */
export function fileLinkFragmentIndex(href: string): number {
  // The dot in a number such as `#v1.2` belongs to the fragment; `#3.7z` ends in an extension.
  const lastPathMark = (/^.*(?:[\\/]|\D\.|\.\D|\.\d+[A-Za-z])/s.exec(href)?.[0].length ?? 0) - 1
  let previous = 0
  let index = href.indexOf('#')
  while (index !== -1 && (index < lastPathMark || index === href.length - 1)) {
    // Starts at the previous `#`, so a link full of them is still read once.
    const filename = href.slice(previous, index).replace(/^.*[\\/]/s, '')
    const name = parseFileLinkLocation(filename)?.pathText ?? filename
    if (/\.[A-Za-z]\w*$/.test(name) || isKnownExtensionlessFilename(name)) {
      break
    }
    previous = index
    index = href.indexOf('#', index + 1)
  }
  return index
}

/** Where a file link's path stops: at its query or fragment, or at the end of the href. */
export function fileLinkPathEnd(href: string): number {
  const suffixIndexes = [fileLinkFragmentIndex(href), href.indexOf('?')]
  return Math.min(href.length, ...suffixIndexes.filter((index) => index !== -1))
}

const URL_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/

// Why: a local path such as `docs/C#/guide.md` has a literal `#`; only a fragment after a file name stays one.
export function encodeLocalPathHashes(href: string): string {
  const scheme = URL_SCHEME_PATTERN.exec(href.trimStart())?.[1]?.toLowerCase()
  if (scheme && scheme !== 'file') {
    return href
  }
  const pathEnd = fileLinkPathEnd(href)
  return `${href.slice(0, pathEnd).replaceAll('#', '%23')}${href.slice(pathEnd)}`
}

/** The text after `#` in `#L10`, `#L10C5`, or a `#L10-L20` / `#L10-20` / `#L10C5-L20C2` range; captures the first line and column. */
export const LINE_HASH_FRAGMENT_SOURCE = String.raw`[Ll](\d+)(?:[Cc](\d+))?(?:-[Ll]?\d+(?:[Cc]\d+)?)?`
const LINE_HASH_FRAGMENT_REGEX = new RegExp(`^#?${LINE_HASH_FRAGMENT_SOURCE}$`)

/** Parses a line hash fragment, with or without its `#`, opening a range at its first line. */
export function parseLineHashFragment(hash: string): LineHashLocation | null {
  const match = LINE_HASH_FRAGMENT_REGEX.exec(hash)
  if (!match) {
    return null
  }
  return parseLineColumn(match[1], match[2])
}

const LINE_RANGE_END = String.raw`\d+(?::\d+)?`
// With the Unicode flag, keep dates and partial ranges (`:12-18:10text`) out of a link in prose.
export const PROSE_LINE_RANGE_END = String.raw`-${LINE_RANGE_END}(?![\p{L}\p{N}\p{M}_\\/-]|:\d|\.[\p{L}\p{N}_])`

// The offset in a timestamp filename like 2026-12-28T10:30:00-0500 or 2026-12-28T10:30:00.123-05:00 is part of the name.
const TIMESTAMP = String.raw`\d{4}-\d\d-\d\d(?:[Tt_ ]|%20)\d\d:\d\d(?::\d\d(?:\.\d+)?)?[+-]\d\d:?\d\d`
const LINE_SUFFIX_SOURCE = String.raw`:(\d+)(?::(\d+))?(?:-${LINE_RANGE_END})?`
const FILE_LINK_LOCATION_REGEX = new RegExp(
  `^(.*?(?:${TIMESTAMP})?)(?:${LINE_SUFFIX_SOURCE})?$`,
  's'
)

export function parseFileLinkLocation(value: string): ParsedFileLinkLocation | null {
  const match = FILE_LINK_LOCATION_REGEX.exec(value)
  const pathText = match?.[1]
  if (!pathText) {
    return null
  }
  // Why: pylint prints 0-based columns (`mod.py:1:0`); a 0 position must not hide the path.
  return { pathText, ...parseLineColumn(match[2], match[3]) }
}

const BARE_FILE_LOCATION_PATTERN = new RegExp(
  String.raw`^[^\s:/\\]*\.[\p{L}\p{N}_+-]+${LINE_SUFFIX_SOURCE}$`,
  'u'
)

/** Same-folder file:line text can look like a URL scheme. */
export function isBareFileLinkLocation(value: string): boolean {
  if (BARE_FILE_LOCATION_PATTERN.test(value)) {
    return true
  }
  const location = parseFileLinkLocation(value)
  return location?.line != null && isKnownExtensionlessFilename(location.pathText)
}

/** Names the same folder explicitly (`./notes.md:12`) so URL parsers don't read `notes.md:` as a scheme. */
export function toSameFolderFileLinkHref(href: string): string {
  return isBareFileLinkLocation(href.replace(/[?#].*/s, '')) ? `./${href}` : href
}

/** Formats the starting position as `path`, `path:line`, or `path:line:column`. */
export function formatFileLinkLocation(location: {
  pathText: string
  line: number | null
  column?: number | null
}): string {
  if (location.line === null) {
    return location.pathText
  }
  const column = location.column == null ? '' : `:${location.column}`
  return `${location.pathText}:${location.line}${column}`
}
