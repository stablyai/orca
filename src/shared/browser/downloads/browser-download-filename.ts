import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  clampUtf8TextPrefix,
  getUtf8ByteLength,
  isUtf8ByteLengthWithinLimit
} from '../../text/utf8-byte-limits'

const WINDOWS_RESERVED_FILENAME_CHARS = new Set(['<', '>', ':', '"', '|', '?', '*'])
const WINDOWS_RESERVED_FILENAME =
  /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\.|$)/iu

export const MAX_BROWSER_DOWNLOAD_COLLISION_ATTEMPTS = 1_000
const COMPRESSED_EXTENSION = /^(?:bz|bz2|gz|lz|lzma|lzo|xz|z|zst)$/i
const DOWNLOAD_NAME_LIMIT = 255

export function normalizeBrowserDownloadFilename(
  filename: string,
  platform: NodeJS.Platform
): string {
  // Normalize separators first so basename strips paths from any platform.
  const normalizedSeparators = filename.replace(/\\/g, '/')
  const rawBasename = normalizedSeparators.split('/').at(-1)?.trim() ?? ''
  const safeName = [...rawBasename]
    .map((char) => {
      if (char.charCodeAt(0) < 32 || WINDOWS_RESERVED_FILENAME_CHARS.has(char)) {
        return '_'
      }
      return char
    })
    .join('')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!safeName || safeName === '.' || safeName === '..') {
    return 'download'
  }
  return escapeWindowsDeviceName(safeName, platform)
}

/** Windows reads names like `NUL.txt` or `COM1 .log` as devices, so most tools can't open them. */
export function escapeWindowsDeviceName(filename: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') {
    return filename
  }
  const stem = filename.split('.', 1)[0].trimEnd()
  return WINDOWS_RESERVED_FILENAME.test(stem) ? `_${filename}` : filename
}

/** A name another machine sent for a file saved here: no folders, and not a hidden file. */
export function normalizeIncomingDownloadFilename(
  filename: string,
  platform: NodeJS.Platform
): string {
  const visible = normalizeBrowserDownloadFilename(filename, platform).replace(/^[.\s]+/u, '')
  return normalizeBrowserDownloadFilename(visible || 'download', platform)
}

export function buildBrowserDownloadCollisionCandidate(filename: string, suffix: number): string {
  if (suffix === 0) {
    return filename
  }
  const lastDot = filename.lastIndexOf('.')
  const innerDot = lastDot > 0 ? filename.lastIndexOf('.', lastDot - 1) : -1
  const innerExtensionLength = lastDot - innerDot - 1
  const hasCompressedDoubleExtension =
    innerDot > 0 &&
    innerExtensionLength >= 1 &&
    innerExtensionLength <= 4 &&
    COMPRESSED_EXTENSION.test(filename.slice(lastDot + 1))
  const dot = hasCompressedDoubleExtension ? innerDot : lastDot
  const extension = dot > 0 ? filename.slice(dot) : ''
  const stem = extension ? filename.slice(0, -extension.length) : filename
  const number = ` (${suffix})`
  // An existing name over 255 bytes belongs to a filesystem that counts characters instead.
  const countsBytes = isUtf8ByteLengthWithinLimit(filename, DOWNLOAD_NAME_LIMIT)
  const clampPrefix = countsBytes ? clampUtf8TextPrefix : sliceAtCodeUnitLimit
  const budget = DOWNLOAD_NAME_LIMIT - number.length
  const extensionSize = countsBytes ? getUtf8ByteLength(extension) : extension.length
  const shortenedStem = clampPrefix(stem, budget - extensionSize)
  return shortenedStem
    ? `${shortenedStem}${number}${extension}`
    : `${clampPrefix(filename, budget)}${number}`
}
