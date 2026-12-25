/** The name of the folder a chat's relative paths resolve from; undefined for drive, UNC share and
 *  filesystem roots, which have no name an agent would write. */
export function nativeChatRootName(basePath: string | undefined): string | undefined {
  if (!basePath?.trim()) {
    return undefined
  }
  let segments = basePath.split(/[\\/]+/).filter(Boolean)
  if (/^[\\/]{2}/.test(basePath)) {
    // `\\?\C:\…` and `\\?\UNC\server\share\…` device paths, else `\\server\share\…`.
    const device = segments[0] === '?' || segments[0] === '.'
    const prefixLength = device ? (segments[1]?.toUpperCase() === 'UNC' ? 4 : 2) : 2
    segments = segments.slice(prefixLength)
  } else if (/^[a-zA-Z]:$/.test(segments[0] ?? '') || /^[\\/][a-zA-Z][\\/]*$/.test(basePath)) {
    // Drive roots, and MSYS `/c` roots a Windows host reports as the cwd.
    segments = segments.slice(1)
  }
  const name = segments.at(-1)
  return name && name !== '.' && name !== '..' ? name : undefined
}

const UNSAFE_START_PATTERN = /^(?:[\\/~]|\.\.?(?:[\\/]|$)|[a-zA-Z][a-zA-Z0-9+.-]*:)/

/** Agents often name a file in the chat's folder `<folder name>/<file>`. Returns the path under the
 *  folder that names, or null when `pathText` does not start with the root name or the rest could
 *  leave the folder. */
export function stripNativeChatRootName(
  pathText: string,
  rootName: string | undefined,
  windowsHost: boolean
): string | null {
  if (!rootName || UNSAFE_START_PATTERN.test(pathText)) {
    return null
  }
  const head = pathText.slice(0, rootName.length)
  const matches = windowsHost ? head.toLowerCase() === rootName.toLowerCase() : head === rootName
  const separator = pathText[rootName.length]
  if (!matches || !(separator === '/' || (windowsHost && separator === '\\'))) {
    return null
  }
  const remainder = pathText.slice(rootName.length + 1)
  if (
    !remainder ||
    remainder !== remainder.trim() ||
    UNSAFE_START_PATTERN.test(remainder) ||
    remainder.split(/[\\/]/).includes('..')
  ) {
    return null
  }
  return remainder
}
