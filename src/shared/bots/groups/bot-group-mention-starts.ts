// CJK scripts run onto the next word, so `请@Alice` addresses Alice; Latin e-mail names (`a@b`) stay out.
const MENTION_START =
  /(^|[^\p{L}\p{N}_.@]|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}])@/gu
// A link from its first path, query or fragment mark on; a plain `owner=@Alice` has none.
const LINK_TAIL = /[/?#&]\S*/gu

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
