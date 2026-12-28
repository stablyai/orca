import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { createNativeChatFileHref } from './native-chat-href-routing'

export const CODEX_FILE_CITATION_START = ':codex-file-citation{'
export const CODEX_FILE_CITATION_MAX_LENGTH = 8192

export function parseCodexFileCitation(
  source: string,
  start = 0
): { href: string; label: string; end: number } | null {
  if (!source.startsWith(CODEX_FILE_CITATION_START, start)) {
    return null
  }

  const startOfAttributes = start + CODEX_FILE_CITATION_START.length
  const text = source.slice(startOfAttributes, start + CODEX_FILE_CITATION_MAX_LENGTH)
  const attribute = /[ \t]*([a-z_][a-z0-9_]*)[ \t]*=[ \t]*"((?:\\"|\\(?!")|[^"\\\r\n])*)"/gy
  const attributes = new Map<string, string>()
  let offset = 0
  for (let match = attribute.exec(text); match; match = attribute.exec(text)) {
    if ((offset > 0 && !/^[ \t]/.test(match[0])) || attributes.has(match[1])) {
      return null
    }
    attributes.set(match[1], match[2].replace(/\\"/g, '"'))
    offset = attribute.lastIndex
  }

  const close = /^[ \t]*}/.exec(text.slice(offset))
  const path = attributes.get('path')
  const purpose = attributes.get('purpose')
  // Live connector references have a different host contract than filesystem paths.
  if (!close || !path || attributes.has('mode') || (purpose !== 'source' && purpose !== 'output')) {
    return null
  }
  if (/^[\\/]{2}|\p{Cc}/u.test(path)) {
    return null
  }
  const end = startOfAttributes + offset + close[0].length
  if (/^https?:\/\/[^/\\\s]/i.test(path)) {
    try {
      const url = new URL(path)
      if (url.username || url.password) {
        return null
      }
      return { href: url.href, label: url.host, end }
    } catch {
      return null
    }
  }
  const windows = isWindowsAbsolutePathLike(path)
  if (!path.startsWith('/') && !windows) {
    return null
  }
  const label = (windows ? path.split(/[\\/]/) : path.split('/')).at(-1)
  return label ? { href: createNativeChatFileHref(path, 'literal'), label, end } : null
}

/** Hide complete directives while remend closes surrounding markup, including an unmatched [ in a filename. */
export function maskCodexFileCitations(
  source: string
): { text: string; restore: (closed: string) => string } | null {
  let start = source.indexOf(CODEX_FILE_CITATION_START)
  if (start === -1) {
    return null
  }
  const citations: string[] = []
  let text = ''
  let end = 0
  while (start !== -1) {
    const citation = parseCodexFileCitation(source, start)
    if (citation) {
      text += `${source.slice(end, start)}\uE002${citations.length}\uE003`
      citations.push(source.slice(start, citation.end))
      end = citation.end
    }
    start = source.indexOf(
      CODEX_FILE_CITATION_START,
      citation?.end ?? start + CODEX_FILE_CITATION_START.length
    )
  }
  if (!citations.length) {
    return null
  }
  // Keep the block as written rather than overwrite an authored placeholder.
  if (source.includes('\uE002')) {
    return { text: source, restore: () => source }
  }
  return {
    text: text + source.slice(end),
    restore: (closed) =>
      closed.replace(
        /\uE002(\d+)\uE003/g,
        (match, index: string) => citations[Number(index)] ?? match
      )
  }
}

/**
 * Web-search citation markers (`\uE200cite\uE202turn3search0\uE201`) are
 * internal directives with no URL the client can link to, so native chat
 * hides them instead of showing the raw private-use characters. Returns
 * the end offset of a well-formed marker at `start`, or null.
 */
export function parseWebSearchCitationMarker(source: string, start = 0): number | null {
  const match = /^\uE200cite(?:\uE202[^\uE200\uE201\uE202]+)+\uE201/.exec(source.slice(start))
  return match ? start + match[0].length : null
}
