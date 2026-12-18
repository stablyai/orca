import { isWindowsAbsolutePathLike, rebasePathInsideRoot } from '../file-access/cross-platform-path'

const WINDOWS_DRIVE_PATH_PREFIX = /^\/[A-Za-z]:\//

/** A `%` not followed by two hex digits is a literal `%`. */
export function escapeLiteralPercent(text: string): string {
  return text.replace(/%(?![0-9A-Fa-f]{2})/g, '%25')
}

/** URL-style /C:/… names drive C: on any Windows host, including UNC and Git Bash /c/ cwds; `:` cannot be in a Windows file name. */
export function isWindowsFileLinkHost(cwd: string, worktreePath: string): boolean {
  return isWindowsAbsolutePathLike(cwd) || isWindowsAbsolutePathLike(worktreePath)
}

/** Path text as the host reads it: a Windows host opens URL-style /C:/… as C:/…. */
export function toWindowsHostDrivePath(
  pathText: string,
  cwd: string,
  worktreePath: string
): string {
  return WINDOWS_DRIVE_PATH_PREFIX.test(pathText) && isWindowsFileLinkHost(cwd, worktreePath)
    ? pathText.slice(1)
    : pathText
}

const UNC_PATH_PREFIX = /^(?:\\\\|\/\/)([^\\/]+)[\\/]+([^\\/]+)(?:[\\/](.*))?$/

function encodePathSegments(path: string): string {
  return path
    .split('/')
    .map((segment, index) => {
      if (index === 0 && /^[A-Za-z]:$/.test(segment)) {
        return segment
      }
      return encodeURIComponent(segment)
    })
    .join('/')
}

export function filesystemPathToFileUri(filePath: string): string {
  const uncMatch = UNC_PATH_PREFIX.exec(filePath)
  if (uncMatch) {
    const [, host, share, rest = ''] = uncMatch
    const pathSegments = [share, ...rest.replaceAll('\\', '/').split('/').filter(Boolean)]
    // UNC hosts belong in URI authority; file:////server/share loses the host on decode.
    return `file://${encodeURIComponent(host)}/${pathSegments.map(encodeURIComponent).join('/')}`
  }

  const normalizedPath = filePath.startsWith('/') ? filePath : filePath.replaceAll('\\', '/')
  const encodedPath = encodePathSegments(normalizedPath)
  return normalizedPath.startsWith('/') ? `file://${encodedPath}` : `file:///${encodedPath}`
}

function decodeHrefPath(pathHref: string): string {
  try {
    return decodeURIComponent(escapeLiteralPercent(pathHref))
  } catch {
    return pathHref
  }
}

export function filesystemPathHrefToFileUri(filePathHref: string): string {
  const suffixIndex = filePathHref.search(/[?#]/)
  const pathPart = suffixIndex === -1 ? filePathHref : filePathHref.slice(0, suffixIndex)
  // Href text is URL text: decode %20 once so it is not re-encoded as a literal %.
  const fileUri = filesystemPathToFileUri(decodeHrefPath(pathPart))
  if (suffixIndex === -1) {
    return fileUri
  }

  const suffix = filePathHref.slice(suffixIndex)
  const url = new URL(fileUri)
  if (suffix.startsWith('#')) {
    // Keep markdown #L10 as a fragment instead of encoding it into a Windows path.
    url.hash = suffix
    return url.toString()
  }

  const hashIndex = suffix.indexOf('#')
  url.search = hashIndex === -1 ? suffix : suffix.slice(0, hashIndex)
  if (hashIndex !== -1) {
    url.hash = suffix.slice(hashIndex)
  }
  return url.toString()
}

export function fileUriToFilesystemPath(url: URL): string | null {
  if (url.protocol !== 'file:') {
    return null
  }

  let decodedPath: string
  try {
    // URL keeps a bare % from hrefs like 100%.md, so read it as itself instead of failing the path.
    decodedPath = decodeURIComponent(escapeLiteralPercent(url.pathname))
  } catch {
    return null
  }

  if (url.hostname && url.hostname !== 'localhost') {
    return `//${url.hostname}${decodedPath}`
  }

  if (WINDOWS_DRIVE_PATH_PREFIX.test(decodedPath)) {
    return decodedPath.slice(1)
  }

  return decodedPath
}

export function rebaseFileUriInsideRoot(
  uri: string,
  oldRoot: string | undefined,
  newRoot: string | undefined
): string | null {
  const url = URL.parse(uri)
  const path = url && fileUriToFilesystemPath(url)
  const moved = path && oldRoot && newRoot ? rebasePathInsideRoot(path, oldRoot, newRoot) : null
  if (!url || !moved) {
    return null
  }
  const next = new URL(filesystemPathToFileUri(moved))
  const pathname =
    url.pathname.endsWith('/') && !next.pathname.endsWith('/') ? `${next.pathname}/` : next.pathname
  const suffix = url.href.slice(`${url.protocol}//${url.host}${url.pathname}`.length)
  return `${next.protocol}//${next.host}${pathname}${suffix}`
}
