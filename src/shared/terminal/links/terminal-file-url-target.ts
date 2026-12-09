import {
  LINE_HASH_FRAGMENT_SOURCE,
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
  const match = /^.+?(:(\d+)(?::(\d+))?)$/.exec(pathname)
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

  const hashTarget = parseLineHashFragment(parsed.hash)
  if (hashTarget) {
    return { filePath, line: hashTarget.line, column: hashTarget.column }
  }

  // Encoded colons belong to the filename; only a literal URL suffix denotes a location.
  const suffix = parseUrlPathLineSuffix(parsed.pathname)
  if (suffix) {
    const targetPath = filePath.slice(0, -suffix.suffixLength)
    if (!targetPath.endsWith('/') && !targetPath.endsWith('\\')) {
      return { filePath: targetPath, line: suffix.line, column: suffix.column }
    }
  }
  return { filePath, line: null, column: null }
}
