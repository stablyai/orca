// Slack readers cannot open private host paths; reduce recognized targets without file I/O.
//
// Contract, privacy first, in this order of precedence:
// - A Slack `<target|label>` whose target is a private path becomes its words or file name. One whose
//   target is HTML tag markup keeps it as written, as uploaded pages do; any other target is read
//   as prose. Its words are always read as prose.
// - A Markdown link or image whose target is a private path becomes its words or file name.
// - A complete Markdown destination that is an http(s) URL is kept byte for byte (CommonMark:
//   escapes and balanced parentheses, then an optional title and the closing `)`). Its title is
//   read as prose.
// - Any other http(s) URL is kept up to proseUrlEnd's boundary.
// - Every other private-root path, wherever it appears, becomes its file name (`~` for a home).
// URLs of other schemes are prose: a private root inside one is shortened like any other.
// One left-to-right pass; nothing is indexed per text, so memory is the output alone.

const SEGMENT = String.raw`[^\s\\/()<>\[\]{}\x60"'|*]+`
// A root ends at a separator, the end, a non-word character, or a sentence's full stop.
const END = String.raw`(?=[\\/]|$|[^\w.-]|\.(?![\w-]))`
// Windows profile folders may hold spaces: up to three more capitalized words that lead on to a
// separator join the name, so `Ada Lovelace` is one profile but `ada said a\b` keeps its prose.
const PROFILE_WORD = String.raw`[A-Z0-9][^\s\\/()<>\[\]{}\x60"'|*:~]*`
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
const SCAN = new RegExp(
  [
    String.raw`<(?<slack>[^<>|\n]{1,4096})(?:\|(?<slackLabel>[^<>\n]{0,1000}))?>`,
    String.raw`!?\[(?<label>${LABEL})\]\((?=[ \t]{0,64}<?${ROOT})`,
    String.raw`(?<url>(?<![\w.+-])[hH][tT][tT][pP][sS]?:\/\/)`,
    String.raw`(?<bare>${BARE_START}${ROOT}${PATH_CHARS})`
  ].join('|'),
  'g'
)
const STARTS_LOCAL = new RegExp(String.raw`^${ROOT}`)
const HOME_PREFIX = new RegExp(String.raw`^${home(String.raw`(?=[\\/]|$)`)}(?=[\\/]|$)`)
const WINDOWS_TARGET = new RegExp(String.raw`^<?(?:${FILE_PREFIX})?[A-Za-z]:`)
// HTML tag markup is not a Slack link; pages keep it byte for byte, so it is not scanned.
const HTML_TAG =
  /^\/?[A-Za-z][\w-]*(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?)*\s*\/?$/
// Characters a URL cannot hold (RFC 3986), plus whitespace and controls.
const URL_STOP = /[\s\p{Cc}<>"\x60{}|\\^]/u
// What ends a bare CommonMark destination without an escape.
const DESTINATION_STOP = /[\s\p{Cc}<>"\x60]/u
const MARKDOWN_SPACE = /[ \t\n]/
const TRAILING_PUNCTUATION = /[.,;:!?]+$/
const WINDOWS_DRIVE_TAIL = /[A-Za-z]:$/
// Every Markdown reference this reads ends within this many characters of its `(`.
const MAX_REFERENCE_CHARS = 4096

function isMarkdownEscape(text: string, index: number): boolean {
  const code = text.charCodeAt(index + 1)
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  )
}

function escapedAt(text: string, index: number): boolean {
  let backslashes = 0
  while (index > 0 && text[--index] === '\\') {
    backslashes++
  }
  return backslashes % 2 !== 0
}

// `](`, escaped or not, starts the next reference: no reference read here runs past one.
const opensReference = (text: string, index: number): boolean =>
  text[index] === ']' && text[index + 1] === '('

/**
 * Where a prose http(s) URL starting at `start` ends: before whitespace or a character no URL
 * holds, before any `'`, before a `)` or `]` it did not open, before a `](`, and before a Windows
 * drive. All of it is kept as is.
 */
function proseUrlEnd(text: string, start: number): number {
  let parens = 0
  let brackets = 0
  let index = start
  for (; index < text.length; index++) {
    const char = text[index]
    if (URL_STOP.test(char) || char === "'" || opensReference(text, index)) {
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
    }
  }
  // A URL cannot hold a backslash; a drive letter just before one starts a Windows path instead.
  return text[index] === '\\' && WINDOWS_DRIVE_TAIL.test(text.slice(start, index))
    ? index - 2
    : index
}

// After a run of Markdown space with at most one line break; -1 at a blank line.
function skipMarkdownSpace(text: string, index: number, limit: number): number {
  let lines = 0
  for (; index < limit && MARKDOWN_SPACE.test(text[index]); index++) {
    if (text[index] === '\n' && ++lines > 1) {
      return -1
    }
  }
  return index
}

/** After the closing delimiter of a title opening at `index`; a `(` title may nest parentheses. */
function titleEnd(text: string, index: number, limit: number): number {
  const opening = text[index]
  if (opening !== '"' && opening !== "'" && opening !== '(') {
    return -1
  }
  const closing = opening === '(' ? ')' : opening
  let depth = 0
  for (let at = index + 1; at < limit; at++) {
    const char = text[at]
    if (char === '\\' && isMarkdownEscape(text, at)) {
      at++
    } else if (char === '\n' && text[at + 1] === '\n') {
      return -1
    } else if (opening === '(' && char === '(') {
      depth++
    } else if (char === closing && depth-- === 0) {
      return at + 1
    }
  }
  return -1
}

/**
 * The end of a complete Markdown destination that starts with the http(s) URL at `start`, right
 * after an unescaped `](`; undefined when the reference is not whole, and the URL is then read as
 * prose. Escapes and balanced parentheses stay in it. A space ends it; a control, `<`, `>`, `"`,
 * backtick or `](` makes it incomplete. An optional title and the closing `)` must follow.
 */
function remoteDestinationEnd(text: string, start: number): number | undefined {
  let open = start
  while (open > 0 && MARKDOWN_SPACE.test(text[open - 1])) {
    open--
  }
  if (
    text[open - 1] !== '(' ||
    text[open - 2] !== ']' ||
    escapedAt(text, open - 2) ||
    skipMarkdownSpace(text, open, start) !== start
  ) {
    return undefined
  }
  const limit = Math.min(text.length, open + MAX_REFERENCE_CHARS)
  let depth = 0
  let end = start
  for (; end < limit; end++) {
    const char = text[end]
    if (opensReference(text, end) || (char === '\\' && opensReference(text, end + 1))) {
      return undefined
    }
    if (char === '\\' && isMarkdownEscape(text, end)) {
      end++
    } else if (DESTINATION_STOP.test(char)) {
      break
    } else if (char === '(') {
      depth++
    } else if (char === ')' && depth-- === 0) {
      return end
    }
  }
  if (end >= limit || depth !== 0 || !MARKDOWN_SPACE.test(text[end])) {
    return undefined
  }
  let after = skipMarkdownSpace(text, end, limit)
  if (after >= 0 && text[after] !== ')') {
    const title = titleEnd(text, after, limit)
    after = title < 0 ? -1 : skipMarkdownSpace(text, title, limit)
  }
  return after >= 0 && text[after] === ')' ? end : undefined
}

/**
 * After the `)` of a local Markdown target whose `(` is at `open`. Balanced parentheses stay in
 * it, and a backslash escapes the next character, except in a Windows target, where it is the
 * separator. Undefined at a line break, a `](`, or past the reference bound.
 */
function localReferenceEnd(text: string, open: number): number | undefined {
  const limit = Math.min(text.length, open + MAX_REFERENCE_CHARS)
  const windows = WINDOWS_TARGET.test(text.slice(open + 1, open + 80).trimStart())
  let depth = 0
  for (let index = open + 1; index < limit; index++) {
    const char = text[index]
    if (char === '\n' || opensReference(text, index)) {
      return undefined
    }
    if (char === '\\' && !windows) {
      if (text[index + 1] === '\n' || opensReference(text, index + 1)) {
        return undefined
      }
      index++
    } else if (char === '(') {
      depth++
    } else if (char === ')' && depth-- === 0) {
      return index + 1
    }
  }
  return undefined
}

/** A local target without its title or angle brackets, in one backward pass. */
function targetOf(raw: string): string {
  let target = raw.trim()
  const closing = target.at(-1)
  const opening = closing === ')' ? '(' : closing
  if (opening === '"' || opening === "'" || opening === '(') {
    for (let index = target.length - 2; index > 0; index--) {
      if (target[index] === opening && /\s/.test(target[index - 1])) {
        target = target.slice(0, index).trimEnd()
        break
      }
    }
  }
  return target.startsWith('<') && target.endsWith('>') ? target.slice(1, -1) : target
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

function slackReferenceText(target: string, label: string | undefined): string {
  const shownLabel = label === undefined ? undefined : redactLocalPaths(label)
  if (STARTS_LOCAL.test(target.trim())) {
    return shownLabel?.trim() || nameOf(target.trim())
  }
  const kept = HTML_TAG.test(target) ? target : redactLocalPaths(target)
  return shownLabel === undefined ? `<${kept}>` : `<${kept}|${shownLabel}>`
}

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
    if (groups.url !== undefined) {
      scan.lastIndex = remoteDestinationEnd(text, match.index) ?? proseUrlEnd(text, scan.lastIndex)
      continue
    }
    let end = scan.lastIndex
    let replacement: string
    if (groups.slack !== undefined) {
      replacement = slackReferenceText(groups.slack, groups.slackLabel)
    } else if (groups.label !== undefined) {
      const referenceEnd = localReferenceEnd(text, end - 1)
      if (referenceEnd === undefined) {
        // Not a whole reference: read on from its next character, so its label and path still are.
        scan.lastIndex = match.index + 1
        continue
      }
      end = referenceEnd
      replacement = wordsOr(groups.label, targetOf(text.slice(scan.lastIndex, end - 1)))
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
