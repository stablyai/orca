import {
  LINE_HASH_FRAGMENT_SOURCE,
  LINE_SUFFIX_SOURCE,
  parseLineColumn,
  parseLineHashFragment,
  type LineHashLocation
} from '../../file-links/file-link-location'
import { fileUriToFilesystemPath } from '../../file-links/file-uri-path'
import { parseWslUncPath } from '../../file-access/wsl-paths'
import { extractUncShareHost, isSameUncHost } from '../../file-access/unc-host'

export type TerminalFileUrlTarget = {
  filePath: string
  line: number | null
  column: number | null
}

export type TerminalFileUrlTargetOptions = {
  allowUncHost?: boolean
  /** Permit only this specific non-WSL UNC server (the workspace's own SMB host). */
  allowedUncHost?: string | null
  /** This machine's hostname; a file URL naming it is local, like `localhost` (RFC 8089). */
  localHostname?: string | null
  /** Printed text only: Node puts an ES module's position after its query (`eslint.config.mjs?mtime=1:7:31`). */
  positionAfterQuery?: boolean
}

// Why: taken whole or not at all, so `#L10n-guide` and `#L1/x` end at `#` as before.
export const TERMINAL_LINE_HASH_FRAGMENT = String.raw`#${LINE_HASH_FRAGMENT_SOURCE}(?![\p{L}\p{N}_\\/-])`

/** Splits a trailing `#L<line>` fragment off a plain path; other `#` stay filename characters. */
export function splitPathLineHash(
  pathText: string
): ({ pathText: string } & LineHashLocation) | null {
  const hashIndex = pathText.lastIndexOf('#')
  const location = hashIndex > 0 ? parseLineHashFragment(pathText.slice(hashIndex)) : null
  return location ? { pathText: pathText.slice(0, hashIndex), ...location } : null
}

const URL_PATH_LINE_SUFFIX_REGEX = new RegExp(`^.+?(${LINE_SUFFIX_SOURCE})$`)

function parseUrlPathLineSuffix(
  pathname: string
): ({ suffixLength: number } & LineHashLocation) | null {
  const match = URL_PATH_LINE_SUFFIX_REGEX.exec(pathname)
  if (!match) {
    return null
  }
  return { suffixLength: match[1].length, ...parseLineColumn(match[2], match[3]) }
}

export function resolveTerminalFileUrlTarget(
  parsed: URL,
  options: TerminalFileUrlTargetOptions = {}
): TerminalFileUrlTarget | null {
  const filePath = fileUriToFilesystemPath(parsed)
  if (!filePath) {
    return null
  }
  const uncHost = extractUncShareHost(filePath)
  const hasRemoteHostname = Boolean(parsed.hostname && parsed.hostname !== 'localhost')
  if ((hasRemoteHostname || uncHost !== null) && parseWslUncPath(filePath) === null) {
    const targetHost = uncHost ?? parsed.hostname
    const permitted =
      options.allowUncHost === true || isSameUncHost(targetHost, options.allowedUncHost)
    if (!permitted) {
      if (!isSameUncHost(parsed.hostname, options.localHostname)) {
        return null
      }
      const local = new URL(parsed)
      local.hostname = ''
      return resolveTerminalFileUrlTarget(local, options)
    }
  }

  // Encoded colons belong to the filename; only a literal URL suffix denotes a location.
  const suffix = parseUrlPathLineSuffix(parsed.pathname)
  const suffixPath = suffix ? filePath.slice(0, -suffix.suffixLength) : ''
  const pathTarget =
    suffix && !suffixPath.endsWith('/') && !suffixPath.endsWith('\\')
      ? { filePath: suffixPath, line: suffix.line, column: suffix.column }
      : { filePath, line: null, column: null }
  const hashTarget = parseLineHashFragment(parsed.hash)
  // Why: a line-less fragment (`#L0`, overflow) must not hide a valid `:line(:col)` suffix.
  if (hashTarget?.line != null) {
    return { filePath: pathTarget.filePath, ...hashTarget }
  }
  const querySuffix =
    options.positionAfterQuery && pathTarget.line === null
      ? parseUrlPathLineSuffix(parsed.search)
      : null
  return querySuffix
    ? { filePath: pathTarget.filePath, line: querySuffix.line, column: querySuffix.column }
    : pathTarget
}
