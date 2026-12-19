import { type ExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import {
  type FilenameLimit,
  insertBoundedFilenameSuffix
} from '../../file-names/bounded-filename-suffix'

const WINDOWS_RESERVED_FILENAME_CHARS = new Set(['<', '>', ':', '"', '|', '?', '*'])
const WINDOWS_RESERVED_FILENAME =
  /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\.|$)/iu

export const MAX_BROWSER_DOWNLOAD_COLLISION_ATTEMPTS = 1_000
const COMPRESSED_EXTENSION = /^(?:bz|bz2|gz|lz|lzma|lzo|xz|z|zst)$/i

// ext4 counts UTF-8 bytes and APFS UTF-16 units. NTFS allows 255 units, but a Chromium
// download on Windows was measured to interrupt at 255 units, so stop at 254.
export function downloadFilenameLimit(platform: NodeJS.Platform): FilenameLimit {
  if (platform === 'win32') {
    return { maxLength: 254, countsBytes: false }
  }
  return { maxLength: 255, countsBytes: platform !== 'darwin' }
}

// 255 UTF-8 bytes never exceed 255 UTF-16 units, so every common filesystem accepts the name.
const PORTABLE_FILENAME_LIMIT: FilenameLimit = { maxLength: 255, countsBytes: true }

function fitDownloadFilename(filename: string, limit: FilenameLimit): string {
  return insertBoundedFilenameSuffix(filename, downloadStemEnd(filename), '', limit)
}

/** Where a numbered copy's suffix goes: before `.tar.gz` or `.user.js` as a whole, as Chrome does. */
function downloadStemEnd(filename: string): number {
  const lastDot = filename.lastIndexOf('.')
  const innerDot = lastDot > 0 ? filename.lastIndexOf('.', lastDot - 1) : -1
  const innerExtensionLength = lastDot - innerDot - 1
  const hasCompressedDoubleExtension =
    innerDot > 0 &&
    innerExtensionLength >= 1 &&
    innerExtensionLength <= 4 &&
    COMPRESSED_EXTENSION.test(filename.slice(lastDot + 1))
  const hasUserScriptExtension =
    innerDot > 0 && filename.slice(innerDot + 1).toLowerCase() === 'user.js'
  const dot = hasCompressedDoubleExtension || hasUserScriptExtension ? innerDot : lastDot
  return dot > 0 ? dot : filename.length
}

export function normalizeBrowserDownloadFilename(
  filename: string,
  platform: NodeJS.Platform,
  limit: FilenameLimit = downloadFilenameLimit(platform)
): string {
  // Normalize separators first so basename strips paths from any platform.
  const normalizedSeparators = filename.replace(/\\/g, '/')
  const rawBasename = normalizedSeparators.split('/').at(-1)?.trim() ?? ''
  const charSafeName = [...rawBasename]
    .map((char) => {
      if (char.charCodeAt(0) < 32 || WINDOWS_RESERVED_FILENAME_CHARS.has(char)) {
        return '_'
      }
      return char
    })
    .join('')
  // Strip before shortening so a trailing dot isn't read as the extension, and after,
  // since cutting a long stem can leave one.
  const fittedName = trimFilenameEnd(fitDownloadFilename(trimFilenameEnd(charSafeName), limit))
  if (!fittedName || fittedName === '.' || fittedName === '..') {
    return 'download'
  }
  // Escape after shortening, which can cut a stem down to `CON`, then fit the added `_` too.
  const escapedName = escapeWindowsDeviceName(fittedName, platform)
  return escapedName === fittedName ? fittedName : fitDownloadFilename(escapedName, limit)
}

const TRAILING_FILENAME_CHAR = /[.\s]/u

// A backward scan, since `/[.\s]+$/` backtracks quadratically over a long run of dots.
function trimFilenameEnd(filename: string): string {
  let end = filename.length
  while (end > 0 && TRAILING_FILENAME_CHAR.test(filename[end - 1])) {
    end -= 1
  }
  return filename.slice(0, end)
}

/** Windows reads names like `NUL.txt` or `COM1 .log` as devices, so most tools can't open them. */
export function escapeWindowsDeviceName(filename: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') {
    return filename
  }
  const stem = filename.split('.', 1)[0].trimEnd()
  return WINDOWS_RESERVED_FILENAME.test(stem) ? `_${filename}` : filename
}

/** The workspace host's own limit; the portable one only while its OS is unknown (runtime hosts, SSH before the handshake). */
export function workspaceDownloadFilenameLimit(
  platform: NodeJS.Platform,
  executionHostId: ExecutionHostId,
  sshPlatform?: NodeJS.Platform
): FilenameLimit {
  if (executionHostId === LOCAL_EXECUTION_HOST_ID) {
    return downloadFilenameLimit(platform)
  }
  return sshPlatform ? downloadFilenameLimit(sshPlatform) : PORTABLE_FILENAME_LIMIT
}

/** A name another machine sent for a file saved here: no folders, and not a hidden file. */
export function normalizeIncomingDownloadFilename(
  filename: string,
  platform: NodeJS.Platform
): string {
  const visible = normalizeBrowserDownloadFilename(filename, platform).replace(/^[.\s]+/u, '')
  return normalizeBrowserDownloadFilename(visible || 'download', platform)
}

export function buildBrowserDownloadCollisionCandidate(
  filename: string,
  suffix: number,
  limit: FilenameLimit
): string {
  if (suffix === 0) {
    return filename
  }
  return insertBoundedFilenameSuffix(filename, downloadStemEnd(filename), ` (${suffix})`, limit)
}
