const TEXT_ENCODER = new TextEncoder()
const SCHEME_PREFIX_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//
const PARENT_TRAVERSAL_PATTERN = /(^|[\\/])\.\.([\\/]|$)/

function hasUnsafeControlOrBidiChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true
    }
  }
  return false
}

/** True when the first Unicode code point encodes UTF-8 byte 0x9C (8-bit C1 ST). */
function startsWithUtf8Byte0x9C(value: string): boolean {
  const codePoint = value.codePointAt(0)
  if (codePoint === undefined) {
    return false
  }
  const bytes = TEXT_ENCODER.encode(String.fromCodePoint(codePoint))
  for (const byte of bytes) {
    if (byte === 0x9c) {
      return true
    }
  }
  return false
}

function isSeparatorBoundary(prefix: string, overlapStart: number): boolean {
  if (overlapStart === 0) {
    return true
  }
  const prev = prefix[overlapStart - 1]
  if (prev === '/' || prev === '\\') {
    return true
  }
  const first = prefix[overlapStart]
  return first === '/' || first === '\\'
}

function isFileUriPrefix(prefix: string): boolean {
  return prefix.toLowerCase().startsWith('file:/')
}

function encodeRecoveredSuffix(prefix: string, suffix: string): string {
  if (!isFileUriPrefix(prefix)) {
    return suffix
  }
  // Normalize Windows separators and preserve URL-significant chars in filenames.
  return suffix.replace(/\\/g, '/').replace(/[%#?\s]/g, (char) => encodeURIComponent(char))
}

function matchSuffixAgainstPrefix(comparePrefix: string, visible: string): string | null {
  const normPrefix = comparePrefix.replace(/\\/g, '/')
  const normVisible = visible.replace(/\\/g, '/')
  const maxOverlap = Math.min(normPrefix.length, normVisible.length)
  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    const overlapStart = normPrefix.length - overlap
    if (!isSeparatorBoundary(normPrefix, overlapStart)) {
      continue
    }
    if (!normPrefix.endsWith(normVisible.slice(0, overlap))) {
      continue
    }
    const suffix = visible.slice(overlap)
    if (suffix.length > 0 && startsWithUtf8Byte0x9C(suffix)) {
      return suffix
    }
  }
  // Truncation on the first basename char: `file:///dir/\uFFFD` + `月report.xlsx` (require an extension so titles aren't turned into paths).
  if (
    normPrefix.endsWith('/') &&
    !normVisible.includes('/') &&
    /\.[A-Za-z0-9]{1,12}$/.test(visible) &&
    startsWithUtf8Byte0x9C(visible)
  ) {
    return visible
  }
  return null
}

function decodeFileUriPrefix(prefix: string): string | null {
  if (!isFileUriPrefix(prefix) || !prefix.includes('%')) {
    return null
  }
  try {
    return decodeURIComponent(prefix)
  } catch {
    return null
  }
}

/** Recover an OSC 8 file URI truncated at UTF-8 byte 0x9C (U+FFFD) from visible link cells. */
export function recoverTruncatedOscLinkUri(uri: string, visibleText: string): string {
  if (!uri.endsWith('\uFFFD')) {
    return uri
  }
  const prefix = uri.replace(/\uFFFD+$/, '')
  if (!prefix) {
    return uri
  }
  if (SCHEME_PREFIX_PATTERN.test(prefix) && !isFileUriPrefix(prefix)) {
    return uri
  }
  const visible = visibleText.trim()
  if (!visible || hasUnsafeControlOrBidiChar(visible) || PARENT_TRAVERSAL_PATTERN.test(visible)) {
    return uri
  }
  const suffix =
    matchSuffixAgainstPrefix(prefix, visible) ??
    (() => {
      const decoded = decodeFileUriPrefix(prefix)
      return decoded ? matchSuffixAgainstPrefix(decoded, visible) : null
    })()
  if (!suffix) {
    return uri
  }
  return `${prefix}${encodeRecoveredSuffix(prefix, suffix)}`
}

export type TerminalBufferRange = {
  start: { x: number; y: number }
  end: { x: number; y: number }
}

type ReadableTerminalCell = {
  getWidth: () => number
  getChars: () => string
  hasExtendedAttrs?: () => boolean
  extended?: { urlId?: number } | null
}

export type ReadableTerminalBuffer = {
  getLine: (y: number) =>
    | {
        readonly length: number
        getCell: (x: number) => ReadableTerminalCell | undefined
      }
    | undefined
}

function readCellUrlId(cell: ReadableTerminalCell | undefined): number | null {
  if (
    cell &&
    typeof cell.hasExtendedAttrs === 'function' &&
    cell.hasExtendedAttrs() &&
    cell.extended &&
    typeof cell.extended.urlId === 'number' &&
    cell.extended.urlId > 0
  ) {
    return cell.extended.urlId
  }
  return null
}

function rowContainsUrlId(
  buffer: ReadableTerminalBuffer,
  rowIndex: number,
  urlId: number
): boolean {
  if (rowIndex < 0) {
    return false
  }
  const line = buffer.getLine(rowIndex)
  if (!line) {
    return false
  }
  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x)
    if (cell && cell.getWidth() !== 0 && readCellUrlId(cell) === urlId) {
      return true
    }
  }
  return false
}

/** Read visible cell text across a 1-based xterm IBufferRange without right-margin wrap padding. */
export function readTerminalBufferRangeText(
  buffer: ReadableTerminalBuffer | null | undefined,
  range: TerminalBufferRange | null | undefined
): string {
  if (!buffer || !range) {
    return ''
  }
  let result = ''
  let linkUrlId: number | null = null
  for (let y = range.start.y; y <= range.end.y; y += 1) {
    const line = buffer.getLine(y - 1)
    if (!line) {
      continue
    }
    const startCol = Math.max(0, y === range.start.y ? range.start.x - 1 : 0)
    const endCol = Math.min(line.length - 1, y === range.end.y ? range.end.x - 1 : line.length - 1)
    // Trim trailing empty cells (including wide-char wrap pads at the right margin).
    let trimmedEnd = endCol
    while (trimmedEnd >= startCol) {
      const cell = line.getCell(trimmedEnd)
      if (cell && cell.getWidth() !== 0 && cell.getChars() !== '') {
        break
      }
      trimmedEnd -= 1
    }
    for (let x = startCol; x <= trimmedEnd; x += 1) {
      const cell = line.getCell(x)
      if (!cell || cell.getWidth() === 0) {
        continue
      }
      result += cell.getChars() || ' '
      linkUrlId ??= readCellUrlId(cell)
    }
  }
  // Refuse partial rows of an app-wrapped link split across non-wrapped rows with the same urlId.
  if (
    linkUrlId !== null &&
    (rowContainsUrlId(buffer, range.start.y - 2, linkUrlId) ||
      rowContainsUrlId(buffer, range.end.y, linkUrlId))
  ) {
    return ''
  }
  return result
}

export function resolveTerminalOscLinkText(
  uri: string,
  buffer: ReadableTerminalBuffer | null | undefined,
  range: TerminalBufferRange | null | undefined
): string {
  if (!uri.endsWith('\uFFFD')) {
    return uri
  }
  return recoverTruncatedOscLinkUri(uri, readTerminalBufferRangeText(buffer, range))
}
