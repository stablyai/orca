import { escapeLiteralPercent, fileUriToFilesystemPath } from './file-uri-path'

export type LocalFileUrl = {
  filePath: string
  /** Normalized `#...` fragment when present. */
  hash?: string
}

/** File authorities name this machine (`localhost` or none), never an Orca SSH target. */
export function parseLocalFileUrl(input: string): LocalFileUrl | null {
  if (!/^file:\/\//i.test(input) || /\p{Cc}/u.test(input)) {
    return null
  }
  const hashIndex = input.indexOf('#')
  const beforeHash = hashIndex === -1 ? input : input.slice(0, hashIndex)
  if (beforeHash.length === 'file://'.length || /[?]|%2f|%5c/iu.test(beforeHash)) {
    return null
  }
  try {
    const url = new URL(input)
    if (
      (url.hostname && url.hostname !== 'localhost') ||
      url.pathname.startsWith('//') ||
      url.search
    ) {
      return null
    }
    const filePath = fileUriToFilesystemPath(url)
    if (!filePath || /\p{Cc}/u.test(filePath)) {
      return null
    }
    if (url.hash) {
      const decodedHash = decodeURIComponent(escapeLiteralPercent(url.hash))
      if (/\p{Cc}/u.test(decodedHash)) {
        return null
      }
      return { filePath, hash: url.hash }
    }
    return { filePath }
  } catch {
    return null
  }
}

export function isHtmlFilePath(filePath: string): boolean {
  return /\.html?$/i.test(filePath)
}

export function htmlFilePathFromUrl(input: string): string | null {
  const parsed = parseLocalFileUrl(input)
  return parsed && !parsed.hash && isHtmlFilePath(parsed.filePath) ? parsed.filePath : null
}
