import {
  LINE_HASH_FRAGMENT_SOURCE,
  parseFileLinkLocation,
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

type TerminalFileUrlTargetOptions = {
  allowUncHost?: boolean
  /** Permit only this specific non-WSL UNC server (the workspace's own SMB host). */
  allowedUncHost?: string | null
  /** This machine's hostname; a file URL naming it is local, like `localhost` (RFC 8089). */
  localHostname?: string | null
  /** Printed text only: Node puts an ES module's position after its query (`eslint.config.mjs?mtime=1:7:31`). */
  positionAfterQuery?: boolean
  /** Printed stack frames only: Node puts the position after the module URL's fragment (`check.mjs#test:2:9`). */
  positionAfterFragment?: boolean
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

function parseUrlPathLineSuffix(
  pathname: string
): ({ suffixLength: number } & LineHashLocation) | null {
  const location = parseFileLinkLocation(pathname)
  if (!location || location.pathText === pathname) {
    return null
  }
  const { pathText, line, column } = location
  return { suffixLength: pathname.length - pathText.length, line, column }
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
  const suffixSources = [
    options.positionAfterQuery ? parsed.search : null,
    options.positionAfterFragment ? parsed.hash : null
  ]
  const urlSuffix =
    pathTarget.line === null
      ? suffixSources
          .filter((source): source is string => source !== null)
          .map(parseUrlPathLineSuffix)
          .find((candidate) => candidate !== null)
      : null
  return urlSuffix
    ? { filePath: pathTarget.filePath, line: urlSuffix.line, column: urlSuffix.column }
    : pathTarget
}
