import { botItemReferenceNumber } from '../../bots/bot-item-references'
import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { isBareFileLinkLocation, parseFileLinkLocation } from '../../file-links/file-link-location'
import { filesystemPathToFileUri, fileUriToFilesystemPath } from '../../file-links/file-uri-path'
import {
  NATIVE_CHAT_FILE_HREF_PREFIX,
  routeNativeChatHref
} from '../file-access/native-chat-href-routing'

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX = '#orca-native-chat-file-path='
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/
// URL parsing trims only leading and trailing C0 controls and ASCII space. A leading Unicode space
// or control would make the URL fail to parse, so it is padding; a trailing one is encoded into the link.
const LEADING_URL_PADDING = /^[\s\p{Cc}]+/u

export function trimLinkUrlPadding(href: string): string {
  let end = href.length
  while (end > 0 && href.charCodeAt(end - 1) <= 0x20) {
    end--
  }
  return href.slice(0, end).replace(LEADING_URL_PADDING, '')
}

export function formatMarkdownLink(label: string, destination: string): string {
  const escapedLabel = label.replace(/[\\[\]]/g, '\\$&')
  const encodedDestination = destination
    .replace(/\s/g, encodeURIComponent)
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
  return `[${escapedLabel}](${encodedDestination})`
}

function extractNativeChatFileHash(href: string): string | null {
  if (
    href.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX) ||
    href.startsWith(NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX)
  ) {
    return href
  }
  try {
    const url = new URL(href)
    if (
      (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'file:') &&
      (url.hash.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX) ||
        url.hash.startsWith(NATIVE_CHAT_LITERAL_FILE_HREF_PREFIX))
    ) {
      return url.hash
    }
  } catch {
    return null
  }
  return null
}

function formatLineHash(line: number | null, column: number | null): string {
  if (line === null) {
    return ''
  }
  return column !== null ? `#L${line}C${column}` : `#L${line}`
}

function restoreInternalFileHref(fragment: string): string | null {
  const route = routeNativeChatHref(fragment)
  if (route.kind !== 'file') {
    return null
  }
  const location = route.pathKind === 'literal' ? null : parseFileLinkLocation(route.pathText)
  const filePath = location?.pathText ?? route.pathText
  const line = location?.line ?? route.line
  const column = location?.column ?? route.column
  if (!filePath) {
    return null
  }
  const lineHash = formatLineHash(line, column)
  if (filePath.startsWith('/') || isWindowsAbsolutePathLike(filePath)) {
    return `${filesystemPathToFileUri(filePath)}${lineHash}`
  }
  if (SCHEME_PATTERN.test(filePath) && !isBareFileLinkLocation(filePath)) {
    return null
  }
  const encodedRelative = filePath
    .replaceAll('\\', '/')
    .split('/')
    .map(encodeURIComponent)
    .join('/')
  return `${encodedRelative}${lineHash}`
}

/** Restores a DOM anchor's `href` (or `data-orca-bot-item`) to a safe Markdown destination, or null if disallowed. */
export function restoreNativeChatAnchorDestination(
  href: string | null | undefined,
  botItemAttr?: string | null
): { destination: string; rawHref: string } | null {
  if (botItemAttr !== undefined && botItemAttr !== null) {
    const itemNumber = botItemReferenceNumber(`item:${botItemAttr}`)
    if (itemNumber !== null) {
      const destination = `item:${itemNumber}`
      return { destination, rawHref: destination }
    }
  }
  const trimmed = trimLinkUrlPadding(href ?? '')
  if (!trimmed) {
    return null
  }
  const internalHash = extractNativeChatFileHash(trimmed)
  if (internalHash !== null) {
    const restored = restoreInternalFileHref(internalHash)
    return restored ? { destination: restored, rawHref: trimmed } : null
  }
  try {
    const url = new URL(trimmed)
    if (LINK_PROTOCOLS.has(url.protocol)) {
      return { destination: trimmed, rawHref: url.href }
    }
    if (url.protocol === 'file:' && fileUriToFilesystemPath(url) !== null) {
      return { destination: trimmed, rawHref: url.href }
    }
  } catch {
    return null
  }
  return null
}

export function shouldLinkNativeChatLabel(
  label: string,
  destination: string,
  rawHref: string
): boolean {
  return (
    label !== destination &&
    label !== rawHref &&
    `mailto:${label}` !== destination &&
    `mailto:${label}` !== rawHref
  )
}

const WORD_CHAR = /[\p{L}\p{N}_]/u

export function anchorLabelText(anchor: Node): string {
  return (anchor.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export function isAlreadyMarkdownLinked(text: string, at: number, end: number): boolean {
  return text[at - 1] === '[' && text.startsWith('](', end)
}

/** The label's next whole-word occurrence, so a short label cannot land inside a longer word. */
export function findWholeWordLabel(
  text: string,
  label: string,
  from: number,
  budget: { left: number }
): number {
  const startsWord = WORD_CHAR.test(label[0])
  const endsWord = WORD_CHAR.test(label.at(-1) ?? '')
  for (let start = from; budget.left > 0;) {
    const at = text.indexOf(label, start)
    budget.left -= (at === -1 ? text.length : at + 1) - start
    if (at === -1) {
      return -1
    }
    const end = at + label.length
    if (
      !(startsWord && at > 0 && WORD_CHAR.test(text[at - 1])) &&
      !(endsWord && end < text.length && WORD_CHAR.test(text[end]))
    ) {
      return at
    }
    start = at + 1
  }
  return -1
}

function isWholeAnchorSelected(range: Range, anchor: Element): boolean {
  const doc = anchor.ownerDocument
  if (anchor.contains(range.startContainer)) {
    const before = doc.createRange()
    before.setStart(anchor, 0)
    before.setEnd(range.startContainer, range.startOffset)
    if (before.toString().trim() !== '') {
      return false
    }
  }
  if (anchor.contains(range.endContainer)) {
    const after = doc.createRange()
    after.setStart(range.endContainer, range.endOffset)
    after.setEnd(anchor, anchor.childNodes.length)
    if (after.toString().trim() !== '') {
      return false
    }
  }
  return true
}

export function applyMarkdownLinksFromRange(
  range: Range,
  root: Element,
  text: string,
  excludeSelector?: string
): string {
  if (!text || range.collapsed) {
    return text
  }
  const anchors = root.querySelectorAll('a[href], a[data-orca-bot-item]')
  if (anchors.length === 0) {
    return text
  }
  let result = ''
  let cursor = 0
  const budget = { left: 2 * 1024 * 1024 }
  for (const anchor of anchors) {
    if (budget.left <= 0) {
      break
    }
    if ((excludeSelector && anchor.closest(excludeSelector)) || !range.intersectsNode(anchor)) {
      continue
    }
    if (!isWholeAnchorSelected(range, anchor)) {
      continue
    }
    const label = anchorLabelText(anchor)
    if (!label) {
      continue
    }
    const at = findWholeWordLabel(text, label, cursor, budget)
    if (at < cursor) {
      continue
    }
    const end = at + label.length
    const resolved = restoreNativeChatAnchorDestination(
      anchor.getAttribute('href'),
      anchor.getAttribute('data-orca-bot-item')
    )
    const linked =
      resolved !== null &&
      shouldLinkNativeChatLabel(label, resolved.destination, resolved.rawHref) &&
      !isAlreadyMarkdownLinked(text, at, end)
    result +=
      text.slice(cursor, at) + (linked ? formatMarkdownLink(label, resolved.destination) : label)
    cursor = end
  }
  return result + text.slice(cursor)
}
