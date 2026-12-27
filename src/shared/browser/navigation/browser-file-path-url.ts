import { getCurrentLocalPlatform } from '../../execution-host/execution-host'

const WINDOWS_ABSOLUTE_PATH_PATTERN = /^[A-Za-z]:[\\/].*$/
const WINDOWS_UNC_PATH_PATTERN = /^\\\\[^\s\\/]+[\\/][^\\/]+(?:[\\/].*)?$/
const UNIX_ABSOLUTE_PATH_PATTERN = /^\/.*$/

/** True for input shaped like an absolute filesystem path (POSIX, Windows drive, or UNC). */
export function isAbsoluteFilesystemPathInput(input: string): boolean {
  return (
    UNIX_ABSOLUTE_PATH_PATTERN.test(input) ||
    WINDOWS_ABSOLUTE_PATH_PATTERN.test(input) ||
    WINDOWS_UNC_PATH_PATTERN.test(input)
  )
}

function absolutePathToFileUrl(filePath: string): string {
  // Why: `\` is a filename char on POSIX but a separator on Windows, even in rooted paths like `/foo\bar`.
  const isPosixPath = filePath.startsWith('/') && getCurrentLocalPlatform() !== 'win32'
  const normalizedPath = isPosixPath ? filePath : filePath.replaceAll('\\', '/')
  const segments = normalizedPath.split('/').map((segment, index) => {
    if (index === 0 && /^[A-Za-z]:$/.test(segment)) {
      return segment
    }
    return encodeURIComponent(segment)
  })
  return normalizedPath.startsWith('/')
    ? `file://${segments.join('/')}`
    : `file:///${segments.join('/')}`
}

function windowsUncPathToFileUrl(filePath: string): string {
  const normalizedPath = filePath.replaceAll('\\', '/').replace(/^\/+/, '')
  const [host, ...pathSegments] = normalizedPath.split('/')
  return `file://${host}/${pathSegments.map(encodeURIComponent).join('/')}`
}

export function browserFilePathToUrl(input: string): string | null {
  if (WINDOWS_UNC_PATH_PATTERN.test(input)) {
    return windowsUncPathToFileUrl(input)
  }
  if (UNIX_ABSOLUTE_PATH_PATTERN.test(input) || WINDOWS_ABSOLUTE_PATH_PATTERN.test(input)) {
    return absolutePathToFileUrl(input)
  }
  return null
}
