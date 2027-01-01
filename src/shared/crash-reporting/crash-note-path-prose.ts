import { AUTH_SCHEME } from '../observability/credential-assignment-redaction'
import {
  CJK_SECRET_WORD,
  CJK_VALUE_END,
  redactPath,
  sanitizeCrashReportString
} from './crash-report-redaction'

const REDACTED = /(=?\[redacted[a-z-]*\])/

// Escaped U+3001 U+3002 U+FF01 U+FF0C U+FF1B U+FF1F and the halfwidth U+FF61 U+FF64. No fullwidth colon: a password can follow it.
const SENTENCE_MARKS = '\u3001\u3002\uff01\uff0c\uff1b\uff1f\uff61\uff64'
const OPENERS = '\u2018\u201c\u3008\u300a\u300c\u300e\u3010\u3014\uff08'
const CLOSING_BRACKETS = '\u3009\u300b\u300d\u300f\u3011\u3015\uff09'
// Curly quotes are also apostrophes and English quotes, so they never end a path.
const CLOSING_QUOTES = '\u2019\u201d'

// Any other colon or equals sign may label a password, unless it is the last character.
const PATH_WITHOUT_ASSIGNMENT = /^(?:file:[\\/]*)?(?:[a-z]:)?[^:=\uff1a\uff1d]*[:=\uff1a\uff1d]?$/i
// The last name is then a profile name. Explorer shows the folder in zh, zh-Hant and ja as the escaped words.
const PROFILES_FOLDER_END =
  /[\\/](?:users|homes?|\u7528\u6237|\u4f7f\u7528\u8005|\u30e6\u30fc\u30b6\u30fc)[\\/.]*$/i
// A slash or backslash written as %2F, \u002f or \x2f hides where the profile name starts.
const ESCAPED_SEPARATOR = /%(?:25)*(?:2f|5c)|\\(?:u\{?0*|x)(?:2f|5c)/i
// The shortest token the secret rules know has 15 characters. They miss one glued to a word.
const TOKEN_LENGTH_RUN = /[\w+-]{15}/
// The English words have no prefix part as in SECRET_KEY: here it would rescan a long name from every letter.
const SECRET_WORD = new RegExp(
  String.raw`${CJK_SECRET_WORD}|api ?(?:\u30ad\u30fc|\ud0a4)|token|secret|pass(?:word|phrase)|(?:api|account|access|private)[ _-]?key|authorization`,
  'i'
)
// The zh, ja or ko word for "is" or "set to".
const CJK_IS = String.raw`(?:(?:\u5c31|\u6539|[\u8bbe\u8a2d][\u7f6e\u5b9a]?)?[\u662f\u4e3a\u70ba]|[\u6539\u8bbe\u8a2d]\u6210|[\u306f\u304c\uc740\ub294\uc774\uac00])`
// Such a word right after a secret word, with its value in any script.
const SECRET_STATEMENT = new RegExp(
  String.raw`(?:${SECRET_WORD.source})[${CLOSING_BRACKETS}${CLOSING_QUOTES}]?${CJK_IS}.`,
  'i'
)
const QUOTES = String.raw`"'\x60\\${CLOSING_BRACKETS}${CLOSING_QUOTES}`
const BEFORE_VALUE = String.raw`[\s:=\uff1a\uff1d${OPENERS}${QUOTES}]*`
const VALUE_START = String.raw`${BEFORE_VALUE}(?:${AUTH_SCHEME}\s${BEFORE_VALUE})*`
// After a word for "is", only what starts like a path counts as a value.
const SECRET_LABEL = String.raw`(?:${SECRET_WORD.source})[${QUOTES}]*\s*(?:(?=[:=\uff1a\uff1d])|(?:${CJK_IS}|is\s)(?=${VALUE_START}(?:file:|[a-z]:)?[\\/~%]))`
// Each match takes its value along, so no part of a long note is scanned again for every label before it.
const LABELED_VALUE = new RegExp(
  String.raw`${SECRET_LABEL}${VALUE_START}(?:(?!${CJK_VALUE_END}|${SECRET_LABEL})\S)*`,
  'gi'
)
// A short number after the ja or ko word for token is a usage count, as in the main rules.
const TOKEN_COUNT = new RegExp(
  String.raw`(?<=\u30c8\u30fc\u30af\u30f3|\ud1a0\ud070)[:=\uff1a\uff1d](?:\d{1,3}(?:,\d{3})+|\d{1,5})(?=[\s\u3040-\u9fff\uac00-\ud7a3]|${CJK_VALUE_END}|$)`,
  'g'
)
// Or through a later path that an earlier rule already replaced.
const THROUGH_LAST_EXTENSION = /^.*(?:\.(?:\d*[a-z]|[^\0-\x7f])|\[redacted-path\])/i

/** Also finds a password written without a colon: a secret word with an ASCII letter or digit after it. A
 *  bracket or quote may end `before` right after the secret word. */
function mayHoldSecret(before: string, prose: string): boolean {
  const throughLastAscii = /^.*[a-z0-9]/i.exec(prose)?.[0] ?? ''
  return (
    TOKEN_LENGTH_RUN.test(prose) ||
    (throughLastAscii !== '' && SECRET_WORD.test(before + throughLastAscii.slice(0, -1)))
  )
}

/**
 * Where the prose glued to a path by CJK punctuation starts, or -1 to hide the whole match.
 * A file name may hold the same marks, so whatever could still be path, profile name or password stays hidden.
 * `next` is the character after the path, or '' at the end of the text.
 */
function gluedProseStart(path: string, next: string): number {
  const nameStart = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  if (
    // A replaced secret may have taken the folders before a profile name.
    /^["'`]|\\ |\.\.[\\/]|\[redacted-(?!path)/.test(path) ||
    ESCAPED_SEPARATOR.test(path) ||
    SECRET_STATEMENT.test(path) ||
    PROFILES_FOLDER_END.test(path.slice(0, nameStart))
  ) {
    return -1
  }
  const name = path.slice(nameStart)
  const earliest = THROUGH_LAST_EXTENSION.exec(name)?.[0].length ?? 0
  let depth = 0
  let start = -1
  for (let index = 0; index < name.length; index++) {
    const char = name[index]
    if (OPENERS.includes(char)) {
      depth++
    } else if (depth > 0) {
      depth -= CLOSING_BRACKETS.includes(char) || CLOSING_QUOTES.includes(char) ? 1 : 0
    } else if (CLOSING_QUOTES.includes(char)) {
      // The quote opened before the path, so the marks up to here are in the quoted name.
      start = -1
    } else if (index >= earliest && CLOSING_BRACKETS.includes(char)) {
      start = index
      break
    } else if (index >= earliest && start === -1 && SENTENCE_MARKS.includes(char)) {
      start = index
    }
  }
  if (start === -1) {
    return -1
  }
  const proseStart = nameStart + start
  // The word for token stays, so an ASCII letter or digit later on still hides the prose.
  const withoutCounts = (path.slice(proseStart) + next).replace(TOKEN_COUNT, '')
  const prose = withoutCounts.slice(0, withoutCounts.length - next.length)
  return PATH_WITHOUT_ASSIGNMENT.test(path.slice(0, proseStart) + prose) &&
    !mayHoldSecret(name.slice(earliest, start), prose)
    ? proseStart
    : -1
}

/** Whether `text` shows nothing that `strict` hides, apart from the kept prose after a path. */
function showsOnlyProseMore(text: string, strict: string, keptProse: string[]): boolean {
  let strictIndex = 0
  const parts = text.split(REDACTED)
  for (let index = 0; index < parts.length; index += 2) {
    const part = parts[index]
    let proseLength = 0
    // A secret rule can take a path that is a password. Text after any other placeholder is not prose.
    for (const prose of parts[index - 1]?.endsWith('[redacted-path]') ? keptProse : []) {
      let length = 0
      while (length < prose.length && prose[length] === part[length]) {
        length++
      }
      proseLength = Math.max(proseLength, length)
    }
    const shown = part.slice(proseLength)
    strictIndex = strict.indexOf(shown, strictIndex)
    if (strictIndex === -1) {
      return false
    }
    strictIndex += shown.length
  }
  return true
}

/**
 * For text the user typed. Keeps prose glued to a path, which the rules for machine text hide.
 * Kept prose can change what the secret rules match around it. If that would show more than the
 * rules for machine text do, their result is used.
 */
export function sanitizeCrashReportNotes(notes: string): string {
  const strict = sanitizeCrashReportString(notes, Infinity)
  // A password can look like a path, and an earlier path can hide its label from the secret rules.
  if (Array.from(notes.matchAll(LABELED_VALUE)).some(([match]) => /[\\/~%]/.test(match))) {
    return strict
  }
  const keptProse = new Set<string>()
  const withProse = sanitizeCrashReportString(notes, Infinity, (path, ...args) => {
    const next = String(args.at(-1)).charAt(Number(args.at(-2)) + path.length)
    const start = gluedProseStart(path, next)
    if (start === -1) {
      return redactPath(path, ...args)
    }
    keptProse.add(path.slice(start))
    return `[redacted-path]${path.slice(start)}`
  })
  return showsOnlyProseMore(withProse, strict, [...keptProse]) ? withProse : strict
}
