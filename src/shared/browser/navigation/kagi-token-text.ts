import { redactKagiSessionToken } from './browser-url'

// Ends only where every URL encoder escapes: stopping at a quote or bracket could cut a query before its token.
// `\n` and its like are line breaks in JSON; matched alone, they end a word too.
const WORD = /\\[nrt]|(?:(?!\\[nrt])[^\s"<>])+/g
const NEXT_PART =
  /(?=#|(?:https?|wss?):(?:\\*\/){2}|(?<![\w.@%/\\-])(?:www\.)?kagi\.com(?=[/?:\\]))/i
// Ends a Kagi URL of a list before the next URL.
const LIST_SEPARATOR = /[,;|)\]}]/
// JSON inside JSON doubles its backslashes; starting only at the first of a row keeps the time linear.
const AMPERSAND = /&|(?<!\\)\\+u0026/i
const ESCAPED_AMPERSAND = /(?<!\\)\\+u0026|&amp;/gi
const ESCAPED_SLASH = /(?<!\\)\\+\//g
// Where the text around a URL goes on after its last parameter, such as `)`, `',` or a final dot.
const AFTER_LAST_VALUE = /[^\w.~%+/=-]|\.{1,3}$/

/**
 * Applies `redactKagiSessionToken` to each URL in a text, also in lists, JSON and HTML. Where a token
 * could belong to another site's URL, it stays. Time is linear.
 */
export function redactKagiSessionTokensInText(text: string): string {
  return text.replace(WORD, redactWord)
}

/** Whose URL a part of a word continues. Another site's URL can hold a Kagi URL in its path or as a value in its query. */
type Owner = 'none' | 'kagi' | 'other path' | 'other query'

function redactWord(word: string): string {
  let owner: Owner = 'none'
  let previous = ''
  return word
    .split(NEXT_PART)
    .map((part) => {
      owner = ownerBefore(part, previous, owner)
      const redacted = redactPart(part, owner)
      owner = ownerAfter(part, owner)
      previous = part
      return redacted
    })
    .join('')
}

function ownerBefore(part: string, previous: string, owner: Owner): Owner {
  if (part.startsWith('#')) {
    return 'other query'
  }
  // The next URL of a list owns the token in its own query.
  const lastValue = previous.slice(
    Math.max(...['?', '&', '='].map((c) => previous.lastIndexOf(c))) + 1
  )
  return owner === 'kagi' && part.includes('?') && LIST_SEPARATOR.test(lastValue) ? 'none' : owner
}

function ownerAfter(part: string, owner: Owner): Owner {
  if (owner !== 'other path' && isKagiUrl(part)) {
    return owner === 'none' ? 'kagi' : owner
  }
  if (owner === 'kagi') {
    return owner
  }
  const text = unescapeUrl(part)
  if (/[?&]|=$/.test(text)) {
    return 'other query'
  }
  return text.includes('//') || text.endsWith('/') ? 'other path' : owner
}

function redactPart(part: string, owner: Owner): string {
  if (owner === 'other path') {
    return part
  }
  if (owner === 'other query') {
    // The value ends at the next `&`; what follows is the other site's.
    const end = part.search(AMPERSAND)
    return end === -1 ? redactUrl(part) : redactUrl(part.slice(0, end)) + part.slice(end)
  }
  return owner === 'kagi' ? redactUrl(part, redactKagiQueryPart) : redactUrl(part)
}

function redactUrl(text: string, alsoRedact = (url: string): string => url): string {
  const url = unescapeUrl(text)
  const lastValue = Math.max(url.indexOf('?'), url.lastIndexOf('&')) + 1
  const valueLength = url.slice(lastValue).search(AFTER_LAST_VALUE)
  const end = valueLength === -1 ? url.length : lastValue + valueLength
  const redacted = alsoRedact(redactKagiSessionToken(url.slice(0, end)))
  return redacted === url.slice(0, end) ? text : redacted + url.slice(end)
}

function unescapeUrl(text: string): string {
  return text.replaceAll(ESCAPED_AMPERSAND, '&').replaceAll(ESCAPED_SLASH, '/')
}

const KAGI_QUERY = 'https://kagi.com/?'

function redactKagiQueryPart(part: string): string {
  return redactKagiSessionToken(KAGI_QUERY + part).slice(KAGI_QUERY.length)
}

function isKagiUrl(part: string): boolean {
  const probe = `${unescapeUrl(part).split('?', 1)[0]}?token`
  return redactKagiSessionToken(probe) !== probe
}
