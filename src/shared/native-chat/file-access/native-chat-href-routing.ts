import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import {
  isBareFileLinkLocation,
  parseFileLinkLocation,
  type LineHashLocation
} from '../../file-links/file-link-location'
import { fileUriToFilesystemPath } from '../../file-links/file-uri-path'
import { encodeWellFormedURIComponent } from '../../text/well-formed-uri-component'

export type NativeChatHrefRoute =
  | { kind: 'web'; url: string }
  | {
      kind: 'file'
      pathText: string
      line: number | null
      column: number | null
      /** Non-line `#fragment` forwarded to plugin custom editors as an opaque locator. */
      fragment?: string
      pathKind?: 'literal'
    }
  | { kind: 'none' }

const WEB_SCHEME_PATTERN = /^(?:https?|mailto):/i
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/
export const NATIVE_CHAT_FILE_HREF_PREFIX = '#orca-native-chat-file='
const NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX = '#orca-native-chat-file-path='
const MAX_NATIVE_CHAT_FILE_HREF_DECODES = 4

/** Location text keeps reply parsing; known tool paths retain every filename character. */
export function createNativeChatFileHref(
  pathText: string,
  pathKind: 'location' | 'literal' = 'location',
  fragment?: string
): string {
  const prefix =
    pathKind === 'literal' ? NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX : NATIVE_CHAT_FILE_HREF_PREFIX
  const encodedPath = encodeWellFormedURIComponent(pathText)
  if (pathKind === 'location' && fragment) {
    return `${prefix}${encodedPath}#${encodeWellFormedURIComponent(fragment)}`
  }
  return `${prefix}${encodedPath}`
}

function splitWrappedFileHref(rest: string): { encodedPath: string; encodedFragment: string } {
  const hashIndex = rest.indexOf('#')
  return hashIndex === -1
    ? { encodedPath: rest, encodedFragment: '' }
    : { encodedPath: rest.slice(0, hashIndex), encodedFragment: rest.slice(hashIndex + 1) }
}

function decodeNativeChatFileHref(
  href: string,
  prefix = NATIVE_CHAT_FILE_HREF_PREFIX
): { decoded: string; fragment: string | null } | null {
  if (!href.startsWith(prefix)) {
    return null
  }
  const rawRest = href.slice(prefix.length)
  const { encodedPath, encodedFragment } =
    prefix === NATIVE_CHAT_FILE_HREF_PREFIX
      ? splitWrappedFileHref(rawRest)
      : { encodedPath: rawRest, encodedFragment: '' }
  try {
    const decoded = decodeURIComponent(encodedPath)
    if (prefix === NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX) {
      return decoded ? { decoded, fragment: null } : null
    }
    return decoded && !decoded.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX)
      ? { decoded, fragment: decodeEditorFragment(encodedFragment) }
      : null
  } catch {
    return null
  }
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
  const hashIndex = value.indexOf('#')
  const queryIndex = value.indexOf('?')
  const suffixIndex =
    hashIndex === -1 ? queryIndex : queryIndex === -1 ? hashIndex : Math.min(hashIndex, queryIndex)
  const pathText = suffixIndex === -1 ? value : value.slice(0, suffixIndex)
  const hash = hashIndex === -1 ? '' : value.slice(hashIndex + 1)
  return { pathText, hash }
}

const MAX_FILE_FRAGMENT_LENGTH = 1024

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

function decodeEditorFragment(hash: string): string | null {
  if (!hash) {
    return null
  }
  let decoded = hash
  try {
    decoded = decodeURIComponent(hash)
  } catch {
    decoded = hash
  }
  if (
    decoded.length === 0 ||
    decoded.length > MAX_FILE_FRAGMENT_LENGTH ||
    hasControlCharacter(decoded)
  ) {
    return null
  }
  return decoded
}

/** The `#L` fragment wins for line and column, so a `:line(:col)` path suffix leaves the path. */
function toFileRoute(pathText: string, hash: string): NativeChatHrefRoute {
  const fragment = parseNativeChatLineFragment(hash)
  if (!fragment) {
    const editorFragment = decodeEditorFragment(hash)
    return {
      kind: 'file',
      pathText,
      line: null,
      column: null,
      ...(editorFragment ? { fragment: editorFragment } : {})
    }
  }
  return {
    kind: 'file',
    pathText: parseFileLinkLocation(pathText)?.pathText ?? pathText,
    ...fragment
  }
}

function maybeDecodeHrefPath(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function routeNativeChatHref(href: string | null | undefined): NativeChatHrefRoute {
  let trimmed = href?.trim()
  if (!trimmed) {
    return { kind: 'none' }
  }
  if (trimmed.startsWith(NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX)) {
    const unwrapped = decodeNativeChatFileHref(trimmed, NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX)
    return unwrapped
      ? { kind: 'file', pathText: unwrapped.decoded, line: null, column: null, pathKind: 'literal' }
      : { kind: 'none' }
  }
  let isLiteralFileLocation = false
  let wrappedFragment: string | null = null
  for (let depth = 0; depth < MAX_NATIVE_CHAT_FILE_HREF_DECODES; depth += 1) {
    const unwrapped = decodeNativeChatFileHref(trimmed)
    if (!unwrapped) {
      break
    }
    if (depth === 0 && unwrapped.fragment) {
      wrappedFragment = unwrapped.fragment
    }
    trimmed = unwrapped.decoded.trim()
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
      ...(wrappedFragment ? { fragment: wrappedFragment } : {})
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
      url = new URL(trimmed)
    } catch {
      return { kind: 'none' }
    }
    const pathText = fileUriToFilesystemPath(url)
    if (!pathText) {
      return { kind: 'none' }
    }
    return toFileRoute(pathText, url.hash.slice(1))
  }
  const { pathText, hash } = stripQueryAndHash(trimmed)
  if (
    SCHEME_PATTERN.test(pathText) &&
    !isWindowsAbsolutePathLike(pathText) &&
    !isBareFileLinkLocation(pathText)
  ) {
    return { kind: 'none' }
  }
  const decodedPathText = maybeDecodeHrefPath(pathText)
  return decodedPathText ? toFileRoute(decodedPathText, hash) : { kind: 'none' }
}
