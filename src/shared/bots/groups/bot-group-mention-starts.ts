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

// A possessive, a dash or a bracket names one bot; only plain ends broadcast.
const NAME_SUFFIX = /(?:['\u2019][sS])?[.\u2026]*/uy
const DOTS = /[.\u2026]*/uy
const EVERYONE_BOUNDARY = /^$|[\s,:;!?)]/u
const NAME_BOUNDARY = /^$|[\s,:;!?)\u2013\u2014]/u
const EMPHASIS_BOUNDARY = new RegExp(
  String.raw`^$|[\s,:;!?)\u2013\u2014\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]|${CJK}`,
  'u'
)
const CLOSING_MARKERS = /[*_]+/uy
// Escaped markers, line breaks that start a new Markdown block, and emphasis runs.
const EMPHASIS_TOKEN = /\\[\\*_]|\n(?=[ \t]*(?:\r?\n|#{1,6}[ \t]|[-+*][ \t]|\d+[.)][ \t]))|\*+|_+/gu
const SPACED_WORD = new RegExp(String.raw`(?!${CJK})[\p{L}\p{N}]`, 'u')
// `5*3`, `logs/**`, `arr[@x]`: a marker or bracket glued to code opens nothing.
const GLUED_TO_CODE = new RegExp(String.raw`[/)\]]|${SPACED_WORD.source}`, 'u')

type OpenEmphasis = { '*': number; _: number }

/** The emphasis markers still open before an index. Asked in rising order, so a post stays linear. */
function openEmphasisAt(text: string): (index: number) => OpenEmphasis {
  const tokens = text.matchAll(EMPHASIS_TOKEN)
  let token: RegExpExecArray | undefined = tokens.next().value
  let open: OpenEmphasis = { '*': 0, _: 0 }
  return (index) => {
    for (; token && token.index < index; token = tokens.next().value) {
      const [run] = token
      if (run === '\n') {
        open = { '*': 0, _: 0 }
      } else if (!run.startsWith('\\')) {
        const marker = run.startsWith('*') ? '*' : '_'
        const before = text[token.index - 1] ?? ' '
        const after = text[token.index + run.length] ?? ' '
        const closed =
          /\s/u.test(before) || SPACED_WORD.test(after) ? 0 : Math.min(open[marker], run.length)
        const left = run.length - closed
        const opens = left <= 3 && !/\s/u.test(after) && !GLUED_TO_CODE.test(before)
        open[marker] += (opens ? left : 0) - closed
      }
    }
    return open
  }
}

function skip(text: string, from: number, pattern: RegExp): number {
  pattern.lastIndex = from
  return from + (pattern.exec(text)?.[0].length ?? 0)
}

/** Whether the name or `@everyone` from `start` to `end` ends there: at punctuation, or at the close
 *  of the emphasis or the `[label]` around it. Asked in rising order of `start`. */
export function mentionEnds(
  text: string
): (start: number, end: number, everyone: boolean) => boolean {
  const openAt = openEmphasisAt(text)
  return (start, end, everyone) => {
    let at = skip(text, end, everyone ? DOTS : NAME_SUFFIX)
    let boundary = everyone ? EVERYONE_BOUNDARY : NAME_BOUNDARY
    const closers = skip(text, at, CLOSING_MARKERS)
    if (closers > at) {
      const open = { ...openAt(start) }
      for (const [run] of text.slice(at, closers).matchAll(/\*+|_+/gu)) {
        const marker = run.startsWith('*') ? '*' : '_'
        open[marker] -= run.length
        if (open[marker] < 0) {
          return false
        }
      }
      at = skip(text, closers, DOTS)
      boundary = EMPHASIS_BOUNDARY
    }
    if (everyone || text[at] !== ']') {
      return boundary.test(text[at] ?? '')
    }
    let bracket = start - 1
    while (text[bracket] === '*' || text[bracket] === '_') {
      bracket--
    }
    return (
      text[bracket] === '[' && text[at + 1] !== ':' && !GLUED_TO_CODE.test(text[bracket - 1] ?? '')
    )
  }
}
