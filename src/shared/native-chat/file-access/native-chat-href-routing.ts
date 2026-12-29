import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import {
  encodeLocalPathHashes,
  fileLinkFragmentIndex,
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
const MARKDOWN_PATH_PATTERN = /\.mdx?$/i
/** A line location that no slug text follows: `#L2-L5`, `#L2-L5,L9`; `#l2-cache` and `#l2-3-cache` are headings. */
const LINE_LOCATION_FRAGMENT_PATTERN =
  /^(?:L|line-?)\d+(?:C\d+)?(?:[-:,](?:L|line-?)?\d+(?:C\d+)?)?(?![\p{L}\p{M}\p{N}_-])/iu

/** Location text keeps reply parsing; known tool paths retain every filename character. */
export function createNativeChatFileHref(
  pathText: string,
  pathKind: 'location' | 'literal' = 'location',
  anchor?: string
): string {
  const prefix =
    pathKind === 'literal' ? NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX : NATIVE_CHAT_FILE_HREF_PREFIX
  const href = `${prefix}${encodeWellFormedURIComponent(pathText)}`
  return anchor ? `${href}#${encodeWellFormedURIComponent(anchor)}` : href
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

export function parseNativeChatLineFragment(hash: string): LineHashLocation | null {
  let decoded = hash
  try {
    decoded = decodeURIComponent(hash)
  } catch {}
  const match = /^(?:L|line-?)([1-9]\d*)(?:C(\d+))?\b/i.exec(decoded)
  return match ? { line: Number(match[1]), column: Number(match[2]) || null } : null
}

function stripQueryAndHash(value: string): { pathText: string; hash: string } {
  const hashIndex = fileLinkFragmentIndex(value)
  const queryIndex = value.indexOf('?')
  const suffixIndex =
    hashIndex === -1 ? queryIndex : queryIndex === -1 ? hashIndex : Math.min(hashIndex, queryIndex)
  const pathText = suffixIndex === -1 ? value : value.slice(0, suffixIndex)
  const hash =
    hashIndex === -1
      ? ''
      : value.slice(hashIndex + 1, queryIndex > hashIndex ? queryIndex : undefined)
  return { pathText, hash }
}

/** The `#L` fragment wins for line and column, so a `:line(:col)` path suffix leaves the path. */
function toFileRoute(
  pathText: string,
  hash: string,
  includeAnchor: boolean,
  headingFirst: boolean
): NativeChatHrefRoute {
  const isHeading =
    headingFirst &&
    MARKDOWN_PATH_PATTERN.test(pathText) &&
    !LINE_LOCATION_FRAGMENT_PATTERN.test(decodeURIComponentOrOriginal(hash))
  const fragment = isHeading ? null : parseNativeChatLineFragment(hash)
  if (!fragment) {
    return {
      kind: 'file',
      pathText,
      line: null,
      column: null,
      ...(includeAnchor && hash ? { anchor: hash } : {})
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

/** `headingFirst` reads a Markdown file's `#l2-cache` as a heading, not line 2. */
export function routeNativeChatHrefWithAnchor(
  href: string | null | undefined,
  headingFirst = false
): NativeChatHrefRoute {
  return routeHref(href, true, headingFirst)
}

function routeHref(
  href: string | null | undefined,
  includeAnchor: boolean,
  headingFirst = false
): NativeChatHrefRoute {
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
  let isLiteralFileLocation = false
  let anchor: string | undefined
  for (let depth = 0; depth < MAX_NATIVE_CHAT_FILE_HREF_DECODES; depth += 1) {
    // The wrapped path is encoded, so a later raw `#` can only start its heading.
    const anchorIndex = trimmed.indexOf('#', 1)
    const encodedFileHref = decodeNativeChatFileHref(
      anchorIndex === -1 ? trimmed : trimmed.slice(0, anchorIndex)
    )
    if (!encodedFileHref) {
      break
    }
    if (anchorIndex !== -1) {
      anchor = decodeURIComponentOrOriginal(trimmed.slice(anchorIndex + 1))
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
      ...(includeAnchor && anchor ? { anchor } : {})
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
    return toFileRoute(pathText, url.hash.slice(1), includeAnchor, headingFirst)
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
    ? toFileRoute(decodedPathText, hash, includeAnchor, headingFirst)
    : { kind: 'none' }
}
