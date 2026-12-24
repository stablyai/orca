import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'
import { routeNativeChatHref } from '../native-chat/file-access/native-chat-href-routing'

export const MAX_SPACED_FILE_DESTINATION_LENGTH = 4096
export const MAX_SPACED_FILE_DESTINATION_PAREN_DEPTH = 32

// Valid CommonMark `(dest "title")` / `(dest 'title')` / `(dest (title))` must keep standard parsing.
const COMMONMARK_DEST_WITH_TITLE_PATTERN =
  /^[^\s()<>]+\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))$/
const FILE_OR_SANDBOX_SCHEME_PATTERN = /^(?:file:|sandbox:\/)/i
const RELATIVE_DOT_PREFIX_PATTERN = /^\.\.?\//
const FILE_EXTENSION_SUFFIX_PATTERN =
  /\.[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]{0,15}(?:(?::\d+(?::\d+)?)|(?:#L\d+(?:C\d+)?))?$/u

function hasDisallowedDestinationChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 32 || code === 60 || code === 62 || code === 127) {
      return true
    }
  }
  return false
}

function hasLocalFilePathShape(destination: string): boolean {
  if (FILE_OR_SANDBOX_SCHEME_PATTERN.test(destination) || isWindowsAbsolutePathLike(destination)) {
    return true
  }
  if (destination.startsWith('/')) {
    return (
      !destination.startsWith('//') &&
      (destination.includes('/', 1) || FILE_EXTENSION_SUFFIX_PATTERN.test(destination))
    )
  }
  if (RELATIVE_DOT_PREFIX_PATTERN.test(destination)) {
    return true
  }
  return /[\\/]/.test(destination) && FILE_EXTENSION_SUFFIX_PATTERN.test(destination)
}

/** True when a bare Markdown destination contains spaces and names a local file rather than a CommonMark title or prose. */
export function isSpacedLocalFileDestination(destination: string): boolean {
  if (
    destination.length === 0 ||
    destination.length > MAX_SPACED_FILE_DESTINATION_LENGTH ||
    !destination.includes(' ') ||
    destination.startsWith(' ') ||
    destination.endsWith(' ') ||
    hasDisallowedDestinationChars(destination) ||
    COMMONMARK_DEST_WITH_TITLE_PATTERN.test(destination)
  ) {
    return false
  }
  return hasLocalFilePathShape(destination) && routeNativeChatHref(destination).kind === 'file'
}

/** Scans a bare `(dest)` local file path with unescaped spaces up to its balanced closing `)`. */
export function scanSpacedFileDestination(
  source: string,
  start: number,
  max: number
): { end: number; destination: string } | null {
  if (start >= max) {
    return null
  }
  const firstCode = source.charCodeAt(start)
  if (firstCode <= 32 || firstCode === 41 || firstCode === 60 || firstCode === 62) {
    return null
  }
  const limit = Math.min(max, start + MAX_SPACED_FILE_DESTINATION_LENGTH)
  let balance = 0
  let sawSpace = false
  let destination = ''

  for (let index = start; index < limit; index += 1) {
    const code = source.charCodeAt(index)
    if (code < 32 || code === 60 || code === 62 || code === 127) {
      return null
    }
    if (code === 92 && index + 1 < limit) {
      const next = source.charCodeAt(index + 1)
      if (next === 40 || next === 41) {
        destination += String.fromCharCode(next)
        index += 1
        continue
      }
    }
    if (code === 40) {
      balance += 1
      if (balance > MAX_SPACED_FILE_DESTINATION_PAREN_DEPTH) {
        return null
      }
      destination += '('
      continue
    }
    if (code === 41) {
      if (balance === 0) {
        return sawSpace && isSpacedLocalFileDestination(destination)
          ? { end: index, destination }
          : null
      }
      balance -= 1
      destination += ')'
      continue
    }
    if (code === 32) {
      sawSpace = true
    }
    destination += source[index]
  }

  return null
}
