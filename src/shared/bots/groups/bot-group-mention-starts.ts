import { replaceInlineLinks } from '../../markdown/markdown-inline-links'

const CJK = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30FC]`
const CJK_PUNCTUATION = String.raw`\u3000-\u303F\uFF00-\uFF0F\uFF1A-\uFF20`
// CJK prose runs straight into the `@`; after any other letter it is an email or a handle.
const MENTION_START = new RegExp(String.raw`(^|[^\p{L}\p{N}_.@]|${CJK})@`, 'gu')
const WEB_SEPARATOR = new RegExp(String.raw`(?:${CJK}|[-?&+,:;!$%])`, 'u')
// A link from its first path, query or fragment mark on; a plain `owner=@Alice` has none.
const LINK_TAIL = /[/?#&]\S*/gu
// Stop at CJK punctuation and link closers, keeping paired parentheses inside a URL.
const WEB_ADDRESS = new RegExp(
  String.raw`https?:\/\/(?:[^\s<>()${CJK_PUNCTUATION}]|\([^\s<>()${CJK_PUNCTUATION}]*(?:\)|(?=[${CJK_PUNCTUATION}])))*`,
  'giu'
)

/** Whether an index is inside a match of `pattern`. Asked in rising order, so a long unbroken line
 *  stays linear. */
function matchedAt(text: string, pattern: RegExp): (index: number) => boolean {
  const matches = text.matchAll(pattern)
  let match: RegExpExecArray | undefined = matches.next().value
  return (index) => {
    while (match && match.index + match[0].length <= index) {
      match = matches.next().value
    }
    return match !== undefined && match.index <= index
  }
}

// A pasted @[name](https://...) is prose. Keep [@name](...) and incomplete links addressable.
function profileLinkPrefixes(text: string): Set<number> | undefined {
  if (!text.includes('@[')) {
    return undefined
  }
  const prefixes = new Set<number>()
  replaceInlineLinks(
    text,
    (_label, url, _raw, _image, start) => {
      if (text[start - 1] === '@' && /^https?:\/\/[^\s/?#]/iu.test(url)) {
        prefixes.add(start - 1)
      }
      return ''
    },
    { allowTitles: true }
  )
  return prefixes
}

/** Every `@` in `text` that could start a mention, with the end of the word before its separator.
 *  `inLink`: a `/`, `=` or `#` glues it into a link (`example.org/@Alice`, `?to=@x`), or it follows
 *  CJK text or a query separator in a web address (`https://x.org/?q=review+@Alice`). */
export function* mentionStarts(
  text: string
): Generator<{ start: number; wordEnd: number; inLink: boolean }> {
  const prefixes = profileLinkPrefixes(text)
  const inLinkTail = matchedAt(text, LINK_TAIL)
  const inWebAddress = matchedAt(text, WEB_ADDRESS)
  for (const { index: wordEnd, 1: separator } of text.matchAll(MENTION_START)) {
    const start = wordEnd + separator.length
    if (prefixes?.has(start)) {
      continue
    }
    const inLink =
      (/[/=#]/u.test(separator) && inLinkTail(wordEnd)) ||
      (WEB_SEPARATOR.test(separator) && inWebAddress(wordEnd))
    yield { start, wordEnd, inLink }
  }
}
