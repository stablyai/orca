const CJK = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30FC]`
const CJK_PUNCTUATION = String.raw`\u3000-\u303F\uFF00-\uFF0F\uFF1A-\uFF20`
// CJK prose runs straight into the `@`; after any other letter it is an email or a handle.
const MENTION_START = new RegExp(String.raw`(^|[^\p{L}\p{N}_.@]|${CJK})@`, 'gu')
const WEB_SEPARATOR = new RegExp(String.raw`(?:${CJK}|[?&+,])`, 'u')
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

/** Every `@` in `text` that could start a mention, with the end of the word before its separator.
 *  `inLink`: a `/`, `=` or `#` glues it into a link (`example.org/@Alice`, `?to=@x`), or it follows
 *  CJK text or a query separator in a web address (`https://x.org/?q=review+@Alice`). */
export function* mentionStarts(
  text: string
): Generator<{ start: number; wordEnd: number; inLink: boolean }> {
  const inLinkTail = matchedAt(text, LINK_TAIL)
  const inWebAddress = matchedAt(text, WEB_ADDRESS)
  for (const { index: wordEnd, 1: separator } of text.matchAll(MENTION_START)) {
    const inLink =
      (/[/=#]/u.test(separator) && inLinkTail(wordEnd)) ||
      (WEB_SEPARATOR.test(separator) && inWebAddress(wordEnd))
    yield { start: wordEnd + separator.length, wordEnd, inLink }
  }
}

const WORD_CHAR = /[\p{L}\p{N}_]/u
const SPACE = /\s/u
// Closing punctuation, brackets, and en/em-dashes that can end a mention cleanly.
const CLOSING_BOUNDARY = /[\s,:;!?)}\]\u2013\u2014]/u
const GLUED_AFTER_EMPHASIS =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]/u

/** Linear-time mention-end check for closing punctuation, brackets, possessives, ellipsis,
 *  en/em-dashes, and matched Markdown emphasis closers (never backtracks). */
export function createMentionEndMatcher(
  text: string
): (mentionStart: number, end: number) => boolean {
  let cursor = 0
  let openStars = 0
  let openTildes = 0
  let openUnders = 0

  const advanceEmphasis = (limit: number): void => {
    while (cursor < limit) {
      const ch = text[cursor]
      if (ch === '\n' || ch === '\r') {
        openStars = 0
        openTildes = 0
        openUnders = 0
        cursor += 1
        continue
      }
      if (ch !== '*' && ch !== '~' && ch !== '_') {
        cursor += 1
        continue
      }
      const start = cursor
      while (cursor < limit && text[cursor] === ch) {
        cursor += 1
      }
      const len = cursor - start
      const prev = text[start - 1] ?? ''
      const next = text[cursor] ?? ''
      const isGlob = prev === '/' || prev === '\\'
      const canOpen =
        !isGlob &&
        Boolean(next) &&
        !SPACE.test(next) &&
        (ch !== '_' || !WORD_CHAR.test(prev)) &&
        (ch !== '~' || len === 2)
      const canClose = Boolean(prev) && !SPACE.test(prev) && (ch !== '_' || !WORD_CHAR.test(next))
      if (ch === '*') {
        if (canClose && openStars >= len) {
          openStars -= len
        } else if (canOpen && len <= 3) {
          openStars += len
        }
      } else if (ch === '~') {
        if (len === 2) {
          if (canClose && openTildes >= 2) {
            openTildes -= 2
          } else if (canOpen) {
            openTildes += 2
          }
        }
      } else if (canClose && openUnders >= len) {
        openUnders -= len
      } else if (canOpen && len <= 2) {
        openUnders += len
      }
    }
  }

  return (mentionStart, end) => {
    let pos = end
    if (
      (text[pos] === "'" || text[pos] === '\u2019') &&
      (text[pos + 1] === 's' || text[pos + 1] === 'S') &&
      !WORD_CHAR.test(text[pos + 2] ?? '')
    ) {
      pos += 2
    }
    if (text[pos] === '.') {
      let dotEnd = pos + 1
      while (dotEnd < text.length && text[dotEnd] === '.') {
        dotEnd += 1
      }
      if (WORD_CHAR.test(text[dotEnd] ?? '')) {
        return false
      }
      pos = dotEnd
    } else if (text[pos] === '\u2026') {
      if (WORD_CHAR.test(text[pos + 1] ?? '')) {
        return false
      }
      pos += 1
    }
    if (pos === text.length || CLOSING_BOUNDARY.test(text[pos])) {
      return true
    }
    const mark = text[pos]
    if (mark !== '*' && mark !== '~' && mark !== '_') {
      return false
    }
    let runEnd = pos + 1
    while (runEnd < text.length && text[runEnd] === mark) {
      runEnd += 1
    }
    const runLen = runEnd - pos
    const maxLen = mark === '*' ? 3 : 2
    if (runLen > maxLen || (mark === '~' && runLen !== 2)) {
      return false
    }
    const afterMark = text[runEnd] ?? ''
    if (afterMark === '.' || afterMark === '\u2026') {
      if (WORD_CHAR.test(text[runEnd + 1] ?? '')) {
        return false
      }
    } else if (
      afterMark &&
      !CLOSING_BOUNDARY.test(afterMark) &&
      !GLUED_AFTER_EMPHASIS.test(afterMark)
    ) {
      return false
    }
    advanceEmphasis(mentionStart)
    const open = mark === '*' ? openStars : mark === '~' ? openTildes : openUnders
    return open >= runLen
  }
}
