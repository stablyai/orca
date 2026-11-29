// Slack readers cannot open private host paths; reduce recognized targets without file I/O.
//
// Contract, privacy first:
// - A complete http(s) URL is kept byte for byte (see httpUrlEnd for where one ends).
// - A complete HTML tag of a known element is kept byte for byte, as uploaded pages keep it.
// - A Markdown link or image, or a Slack `<target|label>`, whose target is a private path becomes
//   its words, or the file name when it has none.
// - Every other private-root path, wherever it appears, becomes its file name (`~` for a home).
// One left-to-right pass; nothing is indexed per text, so memory is the output alone.

const SEGMENT = String.raw`[^\s\\/()<>\[\]{}\x60"'|*]+`
// A root ends at a separator, the end, a non-word character, or a sentence's full stop.
const END = String.raw`(?=[\\/]|$|[^\w.-]|\.(?![\w-]))`
// Windows profile folders may hold spaces; only words that lead on to a separator join the name.
const PROFILE_WORD = String.raw`[^\s\\/()<>\[\]{}\x60"'|*:~]+`
const profile = (end: string): string =>
  String.raw`(?:${SEGMENT}(?: ${PROFILE_WORD}){1,3}${end}|${SEGMENT})`
const home = (end: string): string =>
  String.raw`(?:~|\$HOME|\/root|\/(?:Users|home)\/${SEGMENT}|\/mnt\/[A-Za-z]\/Users\/${profile(end)}|[A-Za-z]:[\\/]Users[\\/]${profile(end)})`
const HOME = home(String.raw`(?=[\\/])`)
const FILE_SCHEME = String.raw`[fF][iI][lL][eE]:`
const FILE_PREFIX = String.raw`${FILE_SCHEME}\/\/(?:\/(?=[A-Za-z]:))?`
const ROOT = String.raw`(?:${FILE_PREFIX})?(?:${HOME}|\/(?:Users|home|tmp|private|var\/folders|var\/tmp)|\/mnt\/[A-Za-z]\/Users|[A-Za-z]:[\\/]Users)${END}`
// A root after a word or a relative path's separator is not one, except an unmistakable `X:\`.
const BARE_START = String.raw`(?:(?<![\w./:~$%-])|(?=[A-Za-z]:\\))`
const PATH_CHARS = String.raw`[^\s()<>\[\]{}\x60"'|*]{0,4096}`
// CommonMark-style: one level of balanced brackets in a label.
const LABEL = String.raw`(?:[^[\]\n]|\[[^[\]\n]{0,1000}\]){0,1000}`
// A local target's own parentheses stay in it. A backslash escapes the next character, except in a
// Windows target, where it is the separator: `C:\Users\ada\(draft)\a.md` is one target.
const POSIX_CHAR = String.raw`(?:\\[^\n]|[^()\n\\])`
const POSIX_TARGET = String.raw`(?:${POSIX_CHAR}|\(${POSIX_CHAR}{0,4096}\)){0,4096}`
const WINDOWS_TARGET = String.raw`(?:[^()\n]|\([^()\n]{0,4096}\)){0,4096}`
const LOCAL_TARGET = String.raw`[ \t]{0,64}(?=<?${ROOT})(?:(?=<?(?:${FILE_PREFIX})?[A-Za-z]:)${WINDOWS_TARGET}|${POSIX_TARGET})`
// Elements a page uses; anything else in angle brackets is prose and is scanned.
const HTML_ELEMENTS: ReadonlySet<string> = new Set(
  (
    'a abbr address area article aside audio b base bdi bdo blockquote body br button canvas ' +
    'caption circle cite code col colgroup data datalist dd defs del details dfn dialog div dl dt ' +
    'ellipse em embed fieldset figcaption figure footer form g h1 h2 h3 h4 h5 h6 head header hr ' +
    'html i iframe img input ins kbd label legend li line link main map mark meta meter nav ' +
    'noscript object ol optgroup option output p path picture polygon polyline pre progress q ' +
    'rect s samp script section select small source span strong style sub summary sup svg table ' +
    'tbody td template text textarea tfoot th thead time title tr track tspan u ul use var video wbr'
  ).split(' ')
)
// Quoted values may hold `>` and `|`; names and unquoted values never hold a backslash.
const HTML_ATTRIBUTE = String.raw`[^\s"'<>\/=\\]{1,256}(?:\s{0,64}=\s{0,64}(?:"[^"]{0,4096}"|'[^']{0,4096}'|[^\s"'=<>\x60\\]{1,4096}))?`
const HTML_TAG = String.raw`<\/?(?<tagName>[A-Za-z][A-Za-z0-9]{0,15})(?=[\s/>])(?:\s{1,64}${HTML_ATTRIBUTE}){0,256}\s{0,64}\/?>`
const SCAN = new RegExp(
  [
    HTML_TAG,
    String.raw`!?\[(?<label>${LABEL})\]\((?<target>${LOCAL_TARGET})\)`,
    String.raw`<(?<slack>(?=${ROOT})[^<>|\n]{1,4096})(?:\|(?<slackLabel>[^<>\n]{0,1000}))?>`,
    String.raw`(?<url>(?<![\w.+-])[hH][tT][tT][pP][sS]?:\/\/)`,
    String.raw`(?<bare>${BARE_START}${ROOT}${PATH_CHARS})`
  ].join('|'),
  'g'
)
const HOME_PREFIX = new RegExp(String.raw`^${home(String.raw`(?=[\\/]|$)`)}(?=[\\/]|$)`)
// Characters a URL cannot hold (RFC 3986), plus whitespace and controls.
const URL_STOP = /[\s\p{Cc}<>"\x60{}|\\^]/u
const TRAILING_PUNCTUATION = /[.,;:!?]+$/
const WINDOWS_DRIVE_TAIL = /[A-Za-z]:$/

/**
 * Where an http(s) URL starting at `start` ends: before whitespace or a character no URL holds,
 * before a `)` or `]` it did not open, before a `](` (the next Markdown reference), before a `'`
 * outside its own parentheses or brackets, and before a Windows drive. All of it is kept as is.
 */
function httpUrlEnd(text: string, start: number): number {
  let parens = 0
  let brackets = 0
  let index = start
  for (; index < text.length; index++) {
    const char = text[index]
    if (URL_STOP.test(char) || (char === ']' && text[index + 1] === '(')) {
      break
    }
    if (char === '(') {
      parens++
    } else if (char === '[') {
      brackets++
    } else if (char === ')') {
      if (parens-- === 0) {
        break
      }
    } else if (char === ']') {
      if (brackets-- === 0) {
        break
      }
    } else if (char === "'" && parens === 0 && brackets === 0) {
      break
    }
  }
  // A URL cannot hold a backslash; a drive letter just before one starts a Windows path instead.
  return text[index] === '\\' && WINDOWS_DRIVE_TAIL.test(text.slice(start, index))
    ? index - 2
    : index
}

function isMarkdownEscape(text: string, index: number): boolean {
  const code = text.charCodeAt(index + 1)
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  )
}

function targetOf(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))$/, '')
  return trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1) : trimmed
}

/** A local path's file name; the home folder itself is `~`. Never empty. */
function nameOf(path: string): string {
  const local = path.replace(/^file:\/\/(?:\/(?=[A-Za-z]:))?/i, '')
  const home = HOME_PREFIX.exec(local)?.[0]
  if (home !== undefined && /^[\\/]*$/.test(local.slice(home.length))) {
    return '~'
  }
  return local.split(/[\\/]+/).findLast(Boolean) ?? '~'
}

const wordsOr = (label: string, target: string): string =>
  redactLocalPaths(label).trim() || nameOf(target)

/** Recognized local targets become names or labels; excluded and relative targets stay as written. */
export function redactLocalPaths(text: string): string {
  if (!text) {
    return text
  }
  const scan = new RegExp(SCAN)
  const parts: string[] = []
  let copied = 0
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    const groups = match.groups ?? {}
    if (groups.tagName !== undefined) {
      // A known element's tag is kept whole; any other is prose, read from its next character.
      if (!HTML_ELEMENTS.has(groups.tagName.toLowerCase())) {
        scan.lastIndex = match.index + 1
      }
      continue
    }
    if (groups.url !== undefined) {
      scan.lastIndex = httpUrlEnd(text, scan.lastIndex)
      continue
    }
    let end = scan.lastIndex
    let replacement: string
    if (groups.target !== undefined) {
      replacement = wordsOr(groups.label ?? '', targetOf(groups.target))
    } else if (groups.slack !== undefined) {
      replacement = wordsOr(groups.slackLabel ?? '', groups.slack.trim())
    } else {
      // A bare path keeps a trailing backslash that escapes the Markdown character after it.
      if (text[end - 1] === '\\' && isMarkdownEscape(text, end - 1)) {
        while (text[end - 1] === '\\') {
          end--
        }
      }
      const whole = text.slice(match.index, end)
      const trailing = TRAILING_PUNCTUATION.exec(whole)?.[0] ?? ''
      replacement = nameOf(whole.slice(0, whole.length - trailing.length)) + trailing
    }
    if (replacement !== text.slice(match.index, end)) {
      parts.push(text.slice(copied, match.index), replacement)
      copied = end
    }
    scan.lastIndex = end
  }
  return copied === 0 ? text : parts.join('') + text.slice(copied)
}
