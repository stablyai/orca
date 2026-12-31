import { splitAtProseUrlTerminators } from './prose-url-boundary'

// URL removes these characters, joining an issue number to a number in the next cell or row.
const LINK_FIELD_BREAK = /[\t\r\n]/

function firstLinkField(input: string): string {
  return input.trimStart().split(LINK_FIELD_BREAK, 1)[0].trimEnd()
}

// Empty when a later cell or line holds its own link, so URL parsing rejects the input.
export function soleLinkField(input: string): string {
  const text = input.trim()
  const field = firstLinkField(text)
  return /https?:\/\/[^\s/]/i.test(text.slice(field.length)) ? '' : field
}

// Stops at wrappers (`<url>`, quotes, `[text](url)`) and leaves trailing sentence punctuation and bold or italic marks out.
const HTTP_URL_IN_TEXT_RE =
  /https?:\/\/(?:\[[\da-f:.]+\]|[^\s|/<>()[\]"'`])+\/[^\s|<>()[\]"'`]*[^\s|<>()[\]"'`,.;:!?}*_]/gi

/** Parse text that is, or contains, a link the parser accepts; the first one wins. */
export function findLinkInText<Link>(
  input: string,
  parse: (value: string) => Link | null
): Link | null {
  const direct = parse(firstLinkField(input))
  if (direct) {
    return direct
  }
  // URL hosts may use the full stops as dots; escaped to keep this chunk one-byte in V8.
  const normalized = input.replace(/https?:\/\/[^\s/?#]+/gi, (authority) =>
    authority.replace(/[\u3002\uFF0E\uFF61]/g, '.')
  )
  const segments = splitAtProseUrlTerminators(normalized)
  for (let i = 0; i < segments.length; i += 2) {
    for (const [url] of segments[i].matchAll(HTTP_URL_IN_TEXT_RE)) {
      const link = parse(url)
      if (link) {
        return link
      }
      const prefix = /^([^?#]+?)[,;]https?:\/\//i.exec(url)?.[1]
      const first = prefix && parse(prefix)
      if (first) {
        return first
      }
    }
  }
  return null
}
