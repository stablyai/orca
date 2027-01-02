import { redactKagiSessionToken } from './browser-url'

const URL_START = String.raw`https:(?:\\?/){2}|(?<![\w.@%/\\-])(?:www\.)?kagi\.com(?=[/?:\\])`
// Ends only where every URL encoder escapes: stopping at a quote or bracket could cut a query before its token.
const URL_RUN = new RegExp(String.raw`(?:${URL_START})[^\s"<>#]*`, 'gi')
const NEXT_URL = new RegExp(`(?=${URL_START})`, 'i')
// Where the text around a URL goes on after its last parameter, such as `)`, `',` or a final dot.
const AFTER_LAST_VALUE = /[^\w.~%+/=-]|\.{1,3}$/

/** Applies `redactKagiSessionToken` to each URL in a text, also in lists, JSON and HTML. Time is linear. */
export function redactKagiSessionTokensInText(text: string): string {
  return text.replace(URL_RUN, redactUrlRun)
}

/** URLs with nothing between them that surely ends one: a list, or one inside the query of another. */
function redactUrlRun(run: string): string {
  let inKagiQuery = false
  return run
    .split(NEXT_URL)
    .map((part) => {
      const url = part.replaceAll(/\\u0026|&amp;/gi, '&').replaceAll('\\/', '/')
      const lastValue = Math.max(url.indexOf('?'), url.lastIndexOf('&')) + 1
      const valueLength = url.slice(lastValue).search(AFTER_LAST_VALUE)
      const end = valueLength === -1 ? url.length : lastValue + valueLength
      let redacted = redactKagiSessionToken(url.slice(0, end))
      if (inKagiQuery) {
        redacted = redactKagiQueryPart(redacted)
      }
      inKagiQuery ||= isKagiUrlWithQuery(url)
      return redacted === url.slice(0, end) ? part : redacted + url.slice(end)
    })
    .join('')
}

const KAGI_QUERY = 'https://kagi.com/?'

function redactKagiQueryPart(part: string): string {
  return redactKagiSessionToken(KAGI_QUERY + part).slice(KAGI_QUERY.length)
}

function isKagiUrlWithQuery(url: string): boolean {
  const probe = `${url.split('?', 1)[0]}?token`
  return url.includes('?') && redactKagiSessionToken(probe) !== probe
}
