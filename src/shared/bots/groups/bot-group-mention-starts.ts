const CJK = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30FC]`
// CJK prose runs straight into the `@`; after any other letter it is an email or a handle.
const MENTION_START = new RegExp(String.raw`(^|[^\p{L}\p{N}_.@]|${CJK})@`, 'gu')
const CJK_CHAR = new RegExp(CJK, 'u')
// A link from its first path, query or fragment mark on; a plain `owner=@Alice` has none.
const LINK_TAIL = /[/?#&]\S*/gu
// Up to CJK punctuation, which ends an address that runs into prose.
const WEB_ADDRESS = /https?:\/\/[^\s\u3000-\u303F\uFF00-\uFF0F\uFF1A-\uFF20]*/giu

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

// CJK runs the next word, or full-width punctuation (`，、。：；！？）`), straight onto a name.
const GLUED_END =
  /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]/u
// Dashes may touch the next word. Possessives and dot runs need a boundary.
const PUNCTUATION =
  /^(?:[\u2013\u2014]|(?:['\u2019][sS]|[.\u2026])[.\u2026]*(?=$|[\s,:;!?)\u2013\u2014]))/u
const AFTER_CLOSER = /^(?:$|[\s,:;!?)\u2013\u2014]|['\u2019][sS](?=$|[\s,:;!?)\u2013\u2014]))/u

/** Matches a closing `]` or `*+` (optionally nested like `]**` or `**]`) before a boundary, in O(n). */
function matchCloser(after: string): { kind: ']' | '*'; stars: number } | null {
  let i = /^['\u2019][sS]/.test(after) ? 2 : 0
  while (after[i] === '.' || after[i] === '\u2026') {
    i++
  }
  const ch = after[i]
  if ((ch !== ']' && ch !== '*') || (ch === ']' && after[i + 1] === ':')) {
    return null
  }
  let stars = 0
  if (ch === ']') {
    i++
    while (after[i] === '*') {
      i++
      stars++
    }
  } else {
    while (after[i] === '*') {
      i++
      stars++
    }
    if (after[i] === ']' && after[i + 1] !== ':') {
      i++
    }
  }
  while (after[i] === '.' || after[i] === '\u2026') {
    i++
  }
  return AFTER_CLOSER.test(after.slice(i, i + 3)) ? { kind: ch, stars } : null
}

/** Whether an unclosed run of `stars` asterisks opened earlier on `text`'s line before `start`. */
function hasOpenEmphasis(text: string, start: number, stars: number): boolean {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  let open = false
  for (let i = lineStart; i < start;) {
    if (text[i] !== '*') {
      i++
      continue
    }
    const runStart = i
    while (i < start && text[i] === '*') {
      i++
    }
    if (i - runStart !== stars) {
      continue
    }
    const before = runStart === lineStart ? '' : text[runStart - 1]
    const after = text[i] ?? ''
    if (!open) {
      if ((before === '' || /[\s(:,;[]/u.test(before)) && after !== '' && !/\s/u.test(after)) {
        open = true
      }
    } else if (before !== '' && !/\s/u.test(before)) {
      open = false
    }
  }
  return open
}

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
  const closer = matchCloser(after)
  if (!closer) {
    return false
  }
  if (closer.kind === ']') {
    if (text[start - 1] !== '[') {
      return false
    }
    let before = start - 2
    while (text[before] === '*') {
      before--
    }
    return before < 0 || /[\s(:,;[]/u.test(text[before])
  }
  return hasOpenEmphasis(text, start, closer.stars)
}

/** Every `@` in `text` that could start a mention, with the end of the word before its separator.
 *  `inLink`: a `/`, `=` or `#` glues it into a link (`example.org/@Alice`, `?to=@x`), or it follows
 *  CJK text in a web address (`https://example.org/目录@Alice`). */
export function* mentionStarts(
  text: string
): Generator<{ start: number; wordEnd: number; inLink: boolean }> {
  const inLinkTail = matchedAt(text, LINK_TAIL)
  const inWebAddress = matchedAt(text, WEB_ADDRESS)
  for (const { index: wordEnd, 1: separator } of text.matchAll(MENTION_START)) {
    const inLink =
      (/[/=#]/u.test(separator) && inLinkTail(wordEnd)) ||
      (CJK_CHAR.test(separator) && inWebAddress(wordEnd))
    yield { start: wordEnd + separator.length, wordEnd, inLink }
  }
}
