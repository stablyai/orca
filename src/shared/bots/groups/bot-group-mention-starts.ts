const MENTION_START = /(^|[^\p{L}\p{N}_.@])@/gu
// A link from its first path, query or fragment mark on; a plain `owner=@Alice` has none.
const LINK_TAIL = /[/?#&]\S*/gu

// CJK runs the next word, or full-width punctuation (`，、。：；！？）`), straight onto a name.
const GLUED_END =
  /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]/u
// Dashes may touch the next word. Possessives and dot runs need a boundary.
const PUNCTUATION =
  /^(?:[\u2013\u2014]|(?:['\u2019][sS]|[.\u2026])[.\u2026]*(?=$|[\s,:;!?)\u2013\u2014]))/u
const CLOSER =
  /^(?:['\u2019][sS])?[.\u2026]*(\](?!:)|\*+)(?:\*+|\](?!:))?[.\u2026]*(?=$|[\s,:;!?)\u2013\u2014]|['\u2019][sS](?=$|[\s,:;!?)\u2013\u2014]))/u

/** Only the longest name spelled at an address can end at a glued character. */
export function gluedEnd(
  after: string,
  text: string,
  start: number,
  punctuation: boolean
): boolean {
  if (!punctuation) {
    return GLUED_END.test(after)
  }
  if (GLUED_END.test(after) || PUNCTUATION.test(after)) {
    return true
  }
  // Only close a matching opener: globs, indexed values and Markdown definitions stay data.
  const opener = text[start - 1]
  if (opener !== '[' && opener !== '*') {
    return false
  }
  let before = start - 2
  while (text[before] === '*') {
    before--
  }
  return (
    (before < 0 || /[\s(:,;[]/u.test(text[before])) &&
    CLOSER.exec(after)?.[1]?.[0] === (opener === '[' ? ']' : '*')
  )
}

/** Every `@` in `text` that could start a mention, with the end of the word before its separator.
 *  `inLink`: a `/`, `=` or `#` glues it into a link (`example.org/@Alice`, `?to=@x`). */
export function* mentionStarts(
  text: string
): Generator<{ start: number; wordEnd: number; inLink: boolean }> {
  // One forward pass over the links, so a long unbroken line stays linear.
  const linkTails = text.matchAll(LINK_TAIL)
  let tail: RegExpExecArray | undefined = linkTails.next().value
  for (const { index: wordEnd, 1: separator } of text.matchAll(MENTION_START)) {
    while (tail && tail.index + tail[0].length <= wordEnd) {
      tail = linkTails.next().value
    }
    const inLink = tail !== undefined && tail.index <= wordEnd && /[/=#]/u.test(separator)
    yield { start: wordEnd + separator.length, wordEnd, inLink }
  }
}
