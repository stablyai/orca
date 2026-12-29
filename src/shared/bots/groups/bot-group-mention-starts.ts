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

/** Skip a `.` run or `…` if not glued to a word character (`.com`, `...js`); returns -1 if glued. */
function skipTrailingDots(text: string, pos: number): number {
  const ch = text[pos]
  if (ch !== '.' && ch !== '\u2026') {
    return pos
  }
  let end = pos + 1
  if (ch === '.') {
    while (end < text.length && text[end] === '.') {
      end += 1
    }
  }
  return WORD_CHAR.test(text[end] ?? '') ? -1 : end
}

/** Update an open emphasis counter, consuming any matched prefix before opening leftover markers. */
function updateEmphasisCount(
  open: number,
  len: number,
  maxLen: number,
  canClose: boolean,
  canOpen: boolean
): number {
  let rem = len
  let next = open
  if (canClose && next > 0) {
    const used = Math.min(next, rem)
    next -= used
    rem -= used
  }
  if (rem > 0 && canOpen && rem <= maxLen) {
    next += rem
  }
  return next
}

function emphasisIndex(ch: string): number {
  return ch === '*' ? 0 : ch === '~' ? 1 : ch === '_' ? 2 : -1
}

/** Consume one or more matched Markdown emphasis closing runs; returns -1 if unmatched. */
function consumeEmphasisClosers(text: string, pos: number, open: readonly number[]): number {
  let cursor = pos
  const rem = [...open]
  while (cursor < text.length) {
    const ch = text[cursor]
    const idx = emphasisIndex(ch)
    if (idx < 0) {
      break
    }
    let runEnd = cursor + 1
    while (runEnd < text.length && text[runEnd] === ch) {
      runEnd += 1
    }
    const runLen = runEnd - cursor
    if (runLen > (idx === 0 ? 3 : 2) || (ch === '~' && runLen !== 2) || rem[idx] < runLen) {
      return -1
    }
    rem[idx] -= runLen
    cursor = runEnd
  }
  return cursor > pos ? cursor : -1
}

/** Linear-time mention-end check for closing punctuation, brackets, possessives, ellipsis,
 *  en/em-dashes, and matched Markdown emphasis closers (never backtracks). */
export function createMentionEndMatcher(
  text: string
): (mentionStart: number, end: number) => boolean {
  let cursor = 0
  const open = [0, 0, 0]

  const advanceEmphasis = (limit: number): void => {
    while (cursor < limit) {
      const ch = text[cursor]
      if (ch === '\n' || ch === '\r') {
        cursor += ch === '\r' && text[cursor + 1] === '\n' ? 2 : 1
        while (cursor < limit && (text[cursor] === ' ' || text[cursor] === '\t')) {
          cursor += 1
        }
        if (cursor < limit && (text[cursor] === '\n' || text[cursor] === '\r')) {
          open.fill(0)
        }
        continue
      }
      const idx = emphasisIndex(ch)
      if (idx < 0) {
        cursor += 1
        continue
      }
      const start = cursor
      while (cursor < limit && text[cursor] === ch) {
        cursor += 1
      }
      const len = cursor - start
      if (ch === '~' && len !== 2) {
        continue
      }
      const prev = text[start - 1] ?? ''
      const next = text[cursor] ?? ''
      const canOpen =
        prev !== '/' &&
        prev !== '\\' &&
        Boolean(next) &&
        !SPACE.test(next) &&
        (ch !== '_' || !WORD_CHAR.test(prev))
      const canClose = Boolean(prev) && !SPACE.test(prev) && (ch !== '_' || !WORD_CHAR.test(next))
      open[idx] = updateEmphasisCount(open[idx], len, idx === 0 ? 3 : 2, canClose, canOpen)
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
    pos = skipTrailingDots(text, pos)
    if (pos < 0) {
      return false
    }
    if (pos === text.length || CLOSING_BOUNDARY.test(text[pos])) {
      return true
    }
    if (emphasisIndex(text[pos]) < 0) {
      return false
    }
    advanceEmphasis(mentionStart)
    pos = consumeEmphasisClosers(text, pos, open)
    if (pos < 0) {
      return false
    }
    pos = skipTrailingDots(text, pos)
    return (
      pos >= 0 &&
      (pos === text.length ||
        CLOSING_BOUNDARY.test(text[pos]) ||
        GLUED_AFTER_EMPHASIS.test(text[pos]))
    )
  }
}
