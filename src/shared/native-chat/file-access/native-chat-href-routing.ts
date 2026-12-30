import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { isHtmlFilePath } from '../../file-links/html-file-url'
import {
  encodeLocalPathHashes,
  fileLinkFragmentIndex,
  formatFileLinkLocation,
  type ParsedFileLinkLocation,
  isBareFileLinkLocation,
  parseFileLinkLocation,
  type LineHashLocation
} from '../../file-links/file-link-location'
import { fileUriToFilesystemPath } from '../../file-links/file-uri-path'
import { encodeWellFormedURIComponent } from '../../text/well-formed-uri-component'
import { decodeURIComponentOrOriginal } from '../../text/lenient-uri-decoding'

export type NativeChatHrefRoute =
  | { kind: 'web'; url: string }
  | {
      kind: 'file'
      pathText: string
      line: number | null
      column: number | null
      anchor?: string
      pathKind?: 'literal'
    }
  | { kind: 'none' }

const WEB_SCHEME_PATTERN = /^(?:https?|mailto):/i
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/
export const NATIVE_CHAT_FILE_HREF_PREFIX = '#orca-native-chat-file='
export const NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX = '#orca-native-chat-file-path='
const MAX_NATIVE_CHAT_FILE_HREF_DECODES = 4

/** Location text keeps reply parsing; known tool paths retain every filename character. */
export function createNativeChatFileHref(
  pathText: string,
  pathKind: 'location' | 'literal' = 'location'
): string {
  const prefix =
    pathKind === 'literal' ? NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX : NATIVE_CHAT_FILE_HREF_PREFIX
  return `${prefix}${encodeWellFormedURIComponent(pathText)}`
}

export function nativeChatLocationHref(link: ParsedFileLinkLocation & { anchor?: string }): string {
  const href = createNativeChatFileHref(formatFileLinkLocation(link))
  // Literal hashes in the path are escaped. Only the fragment has a raw separator.
  return link.anchor ? `${href}#${encodeWellFormedURIComponent(link.anchor)}` : href
}

function decodeNativeChatFileHref(
  href: string,
  prefix = NATIVE_CHAT_FILE_HREF_PREFIX
): string | null {
  if (!href.startsWith(prefix)) {
    return null
  }
  try {
    const decoded = decodeURIComponent(href.slice(prefix.length))
    if (prefix === NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX) {
      return decoded || null
    }
    return decoded && !decoded.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX) ? decoded : null
  } catch {
    return null
  }
}

export function decodeNativeChatLiteralFileHref(href: string): string | null {
  return decodeNativeChatFileHref(href, NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX)
}

export function isMarkdownFileLinkPath(pathText: string): boolean {
  return /\.(?:md|mdx|markdown)$/i.test(pathText)
}

export function parseNativeChatLineFragment(
  hash: string,
  requireCompleteFragment = false
): LineHashLocation | null {
  const pattern = requireCompleteFragment
    ? /^(?:L|line-?)([1-9]\d*)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i
    : /^(?:L|line-?)([1-9]\d*)(?:C(\d+))?\b/i
  const match = pattern.exec(decodeURIComponentOrOriginal(hash))
  return match ? { line: Number(match[1]), column: Number(match[2]) || null } : null
}

function stripQueryAndHash(value: string): { pathText: string; hash: string } {
  const hashIndex = fileLinkFragmentIndex(value)
  const queryIndex = value.indexOf('?')
  const suffixIndex =
    hashIndex === -1 ? queryIndex : queryIndex === -1 ? hashIndex : Math.min(hashIndex, queryIndex)
  const pathText = suffixIndex === -1 ? value : value.slice(0, suffixIndex)
  if (isHtmlFilePath(pathText)) {
    const start = value.indexOf('#', pathText.length)
    return { pathText, hash: start === -1 ? '' : value.slice(start + 1) }
  }
  const hash =
    hashIndex === -1
      ? ''
      : value.slice(hashIndex + 1, queryIndex > hashIndex ? queryIndex : undefined)
  return { pathText, hash }
}

export function pdfPageFromFragment(pathText: string, fragment: string): number | null {
  const page = /\.pdf$/i.test(pathText) ? Number(/^page=(\d+)$/.exec(fragment)?.[1]) : 0
  return page > 0 && Number.isSafeInteger(page) ? page : null
}

function viewerKeepsFragment(pathText: string, fragment: string): boolean {
  return (
    fragment !== '' &&
    (isHtmlFilePath(pathText) || pdfPageFromFragment(pathText, fragment) !== null)
  )
}

/** The `#L` fragment wins for line and column, so a `:line(:col)` path suffix leaves the path. */
function toFileRoute(
  pathText: string,
  encodedPathText: string,
  hash: string,
  includeAnchor: boolean
): NativeChatHrefRoute {
  const keepsFragment = viewerKeepsFragment(pathText, hash)
  const requireCompleteFragment =
    includeAnchor &&
    hash !== '' &&
    isMarkdownFileLinkPath(
      decodeURIComponentOrOriginal(
        parseFileLinkLocation(encodedPathText)?.pathText ?? encodedPathText
      )
    )
  const fragment = parseNativeChatLineFragment(hash, keepsFragment || requireCompleteFragment)
  if (!fragment) {
    return {
      kind: 'file',
      pathText,
      line: null,
      column: null,
      ...((includeAnchor || keepsFragment) && hash ? { anchor: hash } : {})
    }
  }
  return {
    kind: 'file',
    pathText: parseFileLinkLocation(pathText)?.pathText ?? pathText,
    ...fragment
  }
}

export function routeNativeChatHref(href: string | null | undefined): NativeChatHrefRoute {
  return routeHref(href, false)
}

export function routeNativeChatHrefWithAnchor(href: string): NativeChatHrefRoute {
  return routeHref(href, true)
}

function routeHref(href: string | null | undefined, includeAnchor: boolean): NativeChatHrefRoute {
  let trimmed = href?.trim()
  if (!trimmed) {
    return { kind: 'none' }
  }
  if (trimmed.startsWith(NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX)) {
    const pathText = decodeNativeChatLiteralFileHref(trimmed)
    return pathText
      ? { kind: 'file', pathText, line: null, column: null, pathKind: 'literal' }
      : { kind: 'none' }
  }
  const split = trimmed.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX) ? trimmed.indexOf('#', 1) : -1
  const anchor = split < 0 ? '' : decodeURIComponentOrOriginal(trimmed.slice(split + 1))
  if (split >= 0) {
    trimmed = trimmed.slice(0, split)
  }
  let isLiteralFileLocation = false
  for (let depth = 0; depth < MAX_NATIVE_CHAT_FILE_HREF_DECODES; depth += 1) {
    const encodedFileHref = decodeNativeChatFileHref(trimmed)
    if (!encodedFileHref) {
      break
    }
    trimmed = encodedFileHref.trim()
    isLiteralFileLocation = true
  }
  if (!trimmed || trimmed.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX)) {
    return { kind: 'none' }
  }
  if (isLiteralFileLocation) {
    // Why: `#`, `?` and `%XX` are legal filename characters, not URL syntax, in wrapped text.
    return {
      kind: 'file',
      pathText: trimmed,
      line: null,
      column: null,
      ...(viewerKeepsFragment(trimmed, anchor) ? { anchor } : {})
    }
  }
  if (trimmed.startsWith('#')) {
    return { kind: 'none' }
  }
  if (WEB_SCHEME_PATTERN.test(trimmed)) {
    return { kind: 'web', url: trimmed }
  }
  // Codex links files as `sandbox:/abs/path`; read it as the file: URL it names.
  if (/^sandbox:\/(?!\/)/i.test(trimmed)) {
    trimmed = `file://${trimmed.slice('sandbox:'.length)}`
  }
  if (/^file:/i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(encodeLocalPathHashes(trimmed))
    } catch {
      return { kind: 'none' }
    }
    const pathText = fileUriToFilesystemPath(url)
    if (!pathText) {
      return { kind: 'none' }
    }
    return toFileRoute(pathText, url.pathname, url.hash.slice(1), includeAnchor)
  }
  const { pathText, hash } = stripQueryAndHash(trimmed)
  const decodedPathText = decodeURIComponentOrOriginal(pathText)
  if (
    SCHEME_PATTERN.test(pathText) &&
    // markdown-it writes `C:\a.png` as `C:%5Ca.png`.
    !isWindowsAbsolutePathLike(decodedPathText) &&
    !isBareFileLinkLocation(pathText)
  ) {
    return { kind: 'none' }
  }
  return decodedPathText
    ? toFileRoute(decodedPathText, pathText, hash, includeAnchor)
    : { kind: 'none' }
}
