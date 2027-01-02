import {
  CJK_API_KEY,
  CJK_SECRET_BASE_WORD,
  CJK_TOKEN_WORD,
  redactPath,
  replaceOffsetAndInput,
  sanitizeCrashReportCore,
  sanitizeCrashReportString,
  truncateCrashReportString
} from './crash-report-redaction'

const MAX_NOTES_SPLIT_INPUT_LENGTH = 16_000
const REDACTED_PATH = '[redacted-path]'
// Private-use tags kept distinct from LABEL_AFTER_PATH (\ue000); notes containing them fail closed.
const SPLIT_START = '\ue001'
const SPLIT_SEP = '\ue002'
const SPLIT_END = '\ue003'
const HAS_INTERNAL_SPLIT_MARKER = /[\ue001-\ue01f]/
// Carry over a first-pass split when LATE_PATH_PATTERNS absorbs a drive letter or tilde.
const CARRY_OVER_SPLIT =
  /^(?:[A-Za-z]:|~)\[redacted-path\](\ue001[\ue010-\ue01f]{1,4}\ue002[^\ue001-\ue003]+\ue003)$/i

// CJK sentence marks (U+3001/3002/FF01/FF0C/FF1B/FF1F/FF61/FF64) and closing brackets.
const HAS_CJK_SPLIT_CHAR =
  /[\u3001\u3002\uff01\uff0c\uff1b\uff1f\uff61\uff64\u3009\u300b\u3011\u3015\uff09]/

// Expanded secret keywords for crash-note path splitting (no token-count exemption).
const NOTES_SECRET_WORD_SOURCE = String.raw`${CJK_SECRET_BASE_WORD}|${CJK_TOKEN_WORD}|${CJK_API_KEY}|\ube44\ubc88|\u79d8[\u94a5\u9470]|\u79c1[\u94a5\u9470]|\u51ed[\u8bc1\u636e]|\u6191[\u8b49\u64da]|\u9a8c\u8bc1\u7801|\u9a57\u8b49\u78bc|\u6697\u8a3c|\u8a8d\u8a3c|token|secret|pass(?:word|phrase|wd|code)|privkey|credential|(?:api|account|access|private)[ _-]?key|authorization|bearer|(?<![a-z])(?:pass|pw|pin|pwd|auth)(?![a-z])`
const NOTES_SECRET_WORD = new RegExp(NOTES_SECRET_WORD_SOURCE, 'i')
const NOTES_SECRET_WORD_GLOBAL = new RegExp(NOTES_SECRET_WORD_SOURCE, 'gi')

const SENTENCE_MARKS = '\u3001\u3002\uff01\uff0c\uff1b\uff1f\uff61\uff64'
const NON_FINAL_COMMA_MARKS = '\u3001\uff0c\uff1b\uff64'
const SENTENCE_FINAL_CJK = /[\u3002\uff01\uff1f\uff61]/
const HAS_CJK_LETTER = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]/
const CLOSING_BRACKET_ONLY_PROSE = /^[\u3009\u300b\u3011\u3015\uff09][\u3002\uff01\uff1f\uff61]*$/
const ASCII_BASENAME = /^[A-Za-z0-9._-]+$/
const ASCII_WORD_OR_LATIN = /[\w\u00c0-\u052f]/
const OPENING_QUOTES = '"\'`\u2018\u201c\u300c\u300e'
// Closing corner quotes U+300D and U+300F are excluded so they never split a path.
const CLOSING_BRACKETS = '\u3009\u300b\u3011\u3015\uff09'
const CLOSING_QUOTES = '\u2019\u201d\u300d\u300f'
const STRICT_CLOSING_QUOTES = '\u201d\u300d\u300f'

const OUTER_CJK_BRACKET_CLOSER: Record<string, string> = {
  '\u3008': '\u3009',
  '\u300a': '\u300b',
  '\u3010': '\u3011',
  '\u3014': '\u3015',
  '\uff08': '\uff09'
}
const MATCHING_CLOSER: Record<string, string> = {
  ...OUTER_CJK_BRACKET_CLOSER,
  '(': ')',
  '[': ']',
  '{': '}',
  '\u2018': '\u2019',
  '\u201c': '\u201d',
  '\u300c': '\u300d',
  '\u300e': '\u300f'
}

const DISALLOWED_PATH_SHAPE = /^["'`]|^file:|\\ |\.\.[\\/]|\[redacted|[\ue001-\ue01f]/i
const BARE_HOST_OR_SHARE_PREFIX = /^(?:\\\\[^\\]+\\|\/\/wsl(?:\$|\.localhost)?[\\/])$/i
// Profile folders across localized OS defaults (en, de, fr, es/pt, it, nl, ru, zh, ja, ko).
const PROFILES_FOLDER_END =
  /[\\/](?:users|homes?|benutzer|utilisateurs|usu[a\u00e1]rios|utenti|gebruikers|\u043f\u043e\u043b\u044c\u0437\u043e\u0432\u0430\u0442\u0435\u043b\u0438|\u7528\u6237|\u4f7f\u7528\u8005|\u30e6\u30fc\u30b6\u30fc|\uc0ac\uc6a9\uc790)[\\/.]*$/iu
// Percent, Unicode/hex/octal, and HTML-entity escaped slashes that could hide a profile boundary.
const ESCAPED_SEPARATOR =
  /%(?:25)*(?:u0*)?(?:2f|5c)|\\(?:u\{?0*(?:2f|5c)|x(?:2f|5c)|0?57|134)|&#(?:0*(?:47|92)|x0*(?:2f|5c));?/i
const PATH_WITHOUT_ASSIGNMENT = /^(?:[a-z]:)?[^:=]*$/i
const TOKEN_LENGTH_RUN = /[\w+~-]{15}/
// Group 1 captures ASCII extensions; non-ASCII extensions still advance earliest safely with /u.
const EXTENSION_TOKEN =
  /\.((?:\d*[a-z][a-z0-9_-]*|(?<![0-9.]\.)\d{2,4}(?=$|[\u3001\u3002\uff01\uff0c\uff1b\uff1f\uff61\uff64\u3009\u300b\u3011\u3015\uff09])))|\.(?:[^\p{ASCII}\u3001\u3002\uff01\uff0c\uff1b\uff1f\uff61\uff64\u2018\u2019\u201c\u201d\u3008-\u3011\u3014\u3015\uff08\uff09\uff1a\uff1d\s]+)/giu
const MULTILINE_CARRY_LINE =
  /^[ \t]*(?:(?:basic|bearer|token)[ \t]*|(?:\\?["'])?[\w-]+(?:\\?["'])?[ \t]*[:=][ \t]*(?:(?:basic|bearer|token)[ \t]*)?)?$/i
const MULTILINE_SECRET_TAIL =
  /(?:[:=]|\b(?:basic|bearer|token|is)|[\u662f\u4e3a\u70ba\u306f])[ \t]*$/i
const SENTENCE_TERMINATOR_END = /[\u3002\uff01\uff1f.!?][ \t]*$/

function isAsciiPathSegChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x2e ||
    code === 0x5f ||
    code === 0x2d
  )
}

function isWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x00a0 ||
    code === 0x3000 ||
    code === 0xfeff
  )
}

function isApostropheAt(text: string, i: number): boolean {
  return (
    i > 0 &&
    i + 1 < text.length &&
    ASCII_WORD_OR_LATIN.test(text[i - 1]!) &&
    ASCII_WORD_OR_LATIN.test(text[i + 1]!)
  )
}

function lastPathIndicatorIndex(nfkc: string): number {
  for (let i = nfkc.length - 1; i >= 0; i--) {
    const ch = nfkc[i]!
    if (
      ch === '/' ||
      ch === '\\' ||
      ch === '~' ||
      ch === '%' ||
      (ch === '&' && nfkc[i + 1] === '#')
    ) {
      return i
    }
  }
  return -1
}

function updateOpenQuote(line: string, initialQuote: string | null): string | null {
  let openQuote = initialQuote
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (openQuote !== null) {
      if ((openQuote === '"' || openQuote === "'" || openQuote === '`') && ch === '\\') {
        i++
        continue
      }
      if (ch === openQuote && !((ch === "'" || ch === '\u2019') && isApostropheAt(line, i))) {
        openQuote = null
      }
    } else if (ch === '"' || ch === '`') {
      openQuote = ch
    } else if (ch === "'") {
      if (i === 0 || !ASCII_WORD_OR_LATIN.test(line[i - 1]!)) {
        openQuote = "'"
      }
    } else if (ch === '\u300c' || ch === '\u300e' || ch === '\u201c' || ch === '\u2018') {
      openQuote = MATCHING_CLOSER[ch]!
    }
  }
  return openQuote
}

type PathContext = { tokenHasScheme: boolean; expectedOuterCloser: string }

/** Forward-only O(N) cursor tracking scheme prefixes on the current whitespace token and unmatched
 *  outer CJK bracket openers on the current line. */
function createPathContextScanner(): (input: string, offset: number) => PathContext {
  let lastInput = ''
  let scannedTo = 0
  let tokenHasScheme = false
  const openOuterBrackets: string[] = []
  return (input, offset) => {
    if (input !== lastInput || offset < scannedTo) {
      lastInput = input
      scannedTo = 0
      tokenHasScheme = false
      openOuterBrackets.length = 0
    }
    for (; scannedTo < offset; scannedTo++) {
      const code = input.charCodeAt(scannedTo)
      if (code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029) {
        tokenHasScheme = false
        openOuterBrackets.length = 0
        continue
      }
      if (isWhitespaceCode(code)) {
        tokenHasScheme = false
      } else if (!tokenHasScheme && code === 0x3a && input.startsWith('://', scannedTo)) {
        tokenHasScheme = true
      }
      const ch = input[scannedTo]!
      const closer = OUTER_CJK_BRACKET_CLOSER[ch]
      if (closer) {
        openOuterBrackets.push(closer)
      } else if (openOuterBrackets.length > 0 && ch === openOuterBrackets.at(-1)) {
        openOuterBrackets.pop()
      }
    }
    return { tokenHasScheme, expectedOuterCloser: openOuterBrackets.at(-1) ?? '' }
  }
}

function encodeSplitId(id: number): string {
  // Base-16 nibble encoding in U+E010..U+E01F so occurrence tags never interact with ASCII regexes.
  let value = id
  let encoded = ''
  do {
    encoded = `${String.fromCharCode(0xe010 + (value & 0xf))}${encoded}`
    value >>>= 4
  } while (value > 0)
  return encoded
}

function tagSplitProse(id: number, prose: string): string {
  return `${REDACTED_PATH}${SPLIT_START}${encodeSplitId(id)}${SPLIT_SEP}${prose}${SPLIT_END}`
}

function carryOverSplit(path: string): string | null {
  const carried = CARRY_OVER_SPLIT.exec(path)
  return carried?.[1] ? `${REDACTED_PATH}${carried[1]}` : null
}

/** Verifies in one O(N) pass that every tagged suffix matches its exact recorded occurrence after
 *  a surviving [redacted-path], with unique occurrence IDs and stripped === strict. */
function verifyAndUnwrapSplitProse(raw: string, strict: string, kept: string[]): string | null {
  const strippedParts: string[] = []
  const cleanParts: string[] = []
  let cursor = 0
  const seenIds = new Set<number>()
  for (;;) {
    const open = raw.indexOf(SPLIT_START, cursor)
    if (open === -1) {
      const tail = raw.slice(cursor)
      if (HAS_INTERNAL_SPLIT_MARKER.test(tail)) {
        return null
      }
      strippedParts.push(tail)
      cleanParts.push(tail)
      break
    }
    const prefix = raw.slice(cursor, open)
    if (HAS_INTERNAL_SPLIT_MARKER.test(prefix) || !raw.endsWith(REDACTED_PATH, open)) {
      return null
    }
    const sep = raw.indexOf(SPLIT_SEP, open + 1)
    const close = sep === -1 ? -1 : raw.indexOf(SPLIT_END, sep + 1)
    if (sep === -1 || close === -1 || sep === open + 1 || sep - open - 1 > 4) {
      return null
    }
    let id = 0
    for (let i = open + 1; i < sep; i++) {
      const nibble = raw.charCodeAt(i) - 0xe010
      if (nibble < 0 || nibble > 15) {
        return null
      }
      id = (id << 4) | nibble
    }
    const span = raw.slice(sep + 1, close)
    if (seenIds.has(id) || id >= kept.length || span !== kept[id]) {
      return null
    }
    seenIds.add(id)
    strippedParts.push(prefix)
    cleanParts.push(prefix, span)
    cursor = close + 1
  }
  return strippedParts.join('') === strict ? cleanParts.join('') : null
}

/** O(N) line-granularity fail-closed pre-scan: true when a non-interior secret keyword precedes a
 *  path on the same line or carries across lines via pendingMultilineSecret. */
function hasSecretBeforePath(notes: string): boolean {
  let pendingMultilineSecret = false
  let pendingQuote: string | null = null
  for (const line of notes.split(/[\r\n\u2028\u2029]/)) {
    const nfkc = line.normalize('NFKC')
    const lineLastPath = lastPathIndicatorIndex(nfkc)
    if (pendingMultilineSecret) {
      if (lineLastPath !== -1) {
        return true
      }
      if (pendingQuote === null && MULTILINE_CARRY_LINE.test(nfkc)) {
        continue
      }
      pendingQuote = updateOpenQuote(line, pendingQuote)
      if (pendingQuote !== null) {
        continue
      }
      pendingMultilineSecret = false
    }

    let cachedRunStart = -1
    let cachedRunEnd = -1
    let cachedIsInterior = false
    let lineHasSecret = false

    for (const match of nfkc.matchAll(NOTES_SECRET_WORD_GLOBAL)) {
      const matchStart = match.index
      const matchEnd = matchStart + match[0].length
      let isInterior = false
      if (matchStart > 0 && matchEnd < nfkc.length) {
        if (matchStart >= cachedRunStart && matchEnd <= cachedRunEnd) {
          isInterior = cachedIsInterior
        } else if (isAsciiPathSegChar(nfkc.charCodeAt(matchStart))) {
          let runStart = matchStart
          while (
            runStart > Math.max(0, cachedRunEnd) &&
            isAsciiPathSegChar(nfkc.charCodeAt(runStart - 1))
          ) {
            runStart--
          }
          let runEnd = matchStart
          while (runEnd < nfkc.length && isAsciiPathSegChar(nfkc.charCodeAt(runEnd))) {
            runEnd++
          }
          const left = runStart > 0 ? nfkc[runStart - 1] : ''
          const right = runEnd < nfkc.length ? nfkc[runEnd] : ''
          const afterRight = runEnd + 1 < nfkc.length ? nfkc.charCodeAt(runEnd + 1) : -1
          cachedRunStart = runStart
          cachedRunEnd = runEnd
          cachedIsInterior =
            (left === '/' || left === '\\') &&
            left === right &&
            afterRight !== -1 &&
            isAsciiPathSegChar(afterRight)
          isInterior = matchEnd <= cachedRunEnd && cachedIsInterior
        }
      }
      if (isInterior) {
        continue
      }
      if (lineLastPath >= matchEnd) {
        return true
      }
      lineHasSecret = true
      break
    }

    if (!lineHasSecret) {
      continue
    }
    const nextQuote = updateOpenQuote(line, null)
    if (
      MULTILINE_SECRET_TAIL.test(nfkc) ||
      !SENTENCE_TERMINATOR_END.test(line) ||
      nextQuote !== null
    ) {
      pendingMultilineSecret = true
      pendingQuote = nextQuote
    }
  }
  return false
}

/** Where CJK prose glued to an unquoted path starts, or -1 to keep the whole match redacted. */
function gluedProseStart(path: string, prevChar: string, expectedOuterCloser: string): number {
  if (prevChar !== '' && OPENING_QUOTES.includes(prevChar)) {
    return -1
  }
  const nameStart = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  const prefix = path.slice(0, nameStart)
  if (
    DISALLOWED_PATH_SHAPE.test(path) ||
    BARE_HOST_OR_SHARE_PREFIX.test(prefix) ||
    PROFILES_FOLDER_END.test(prefix) ||
    ESCAPED_SEPARATOR.test(path) ||
    !PATH_WITHOUT_ASSIGNMENT.test(path.normalize('NFKC'))
  ) {
    return -1
  }

  const name = path.slice(nameStart)
  let earliest = 0
  let lastAsciiExtEnd = -1
  for (const match of name.matchAll(EXTENSION_TOKEN)) {
    const end = match.index + match[0].length
    earliest = end
    lastAsciiExtEnd = match[1] !== undefined ? end : -1
  }

  const stack: string[] = []
  let start = -1
  for (let index = 0; index < name.length; index++) {
    const char = name[index]!
    if (char === '\u2019' && isApostropheAt(name, index)) {
      continue
    }
    const closer = MATCHING_CLOSER[char]
    if (closer) {
      stack.push(closer)
      continue
    }
    if (stack.length > 0) {
      if (char === stack.at(-1)) {
        stack.pop()
      } else if (STRICT_CLOSING_QUOTES.includes(char)) {
        return -1
      }
      continue
    }
    if (CLOSING_QUOTES.includes(char)) {
      return -1
    }
    if (index >= earliest && char === expectedOuterCloser && CLOSING_BRACKETS.includes(char)) {
      start = index
    } else if (index >= earliest && start === -1 && SENTENCE_MARKS.includes(char)) {
      start = index
    }
  }
  if (start === -1) {
    return -1
  }

  const prose = name.slice(start)
  const nfkcProse = prose.normalize('NFKC')
  if (
    nfkcProse.includes('@') ||
    TOKEN_LENGTH_RUN.test(nfkcProse) ||
    NOTES_SECRET_WORD.test(name.normalize('NFKC'))
  ) {
    return -1
  }

  const splitChar = name[start]!
  const isClosingBracket = CLOSING_BRACKETS.includes(splitChar)
  const isNonFinalSplit = NON_FINAL_COMMA_MARKS.includes(splitChar) || isClosingBracket
  if (isNonFinalSplit && lastAsciiExtEnd !== start && start > 0) {
    const proseHasCjk =
      HAS_CJK_LETTER.test(prose) || (isClosingBracket && CLOSING_BRACKET_ONLY_PROSE.test(prose))
    if (
      !proseHasCjk ||
      (!ASCII_BASENAME.test(name.slice(0, start)) && !SENTENCE_FINAL_CJK.test(prose))
    ) {
      return -1
    }
  }
  return nameStart + start
}

/** Sanitizes user-entered crash notes while keeping eligible CJK prose glued after a path,
 *  verified against strict redaction so no hidden content can leak. */
export function sanitizeCrashReportNotes(notes: string, maxLength: number): string {
  const limit =
    Number.isFinite(maxLength) && maxLength >= 0 ? maxLength : MAX_NOTES_SPLIT_INPUT_LENGTH
  if (
    notes.length > MAX_NOTES_SPLIT_INPUT_LENGTH ||
    !HAS_CJK_SPLIT_CHAR.test(notes) ||
    HAS_INTERNAL_SPLIT_MARKER.test(notes)
  ) {
    return sanitizeCrashReportString(notes, limit)
  }
  const strict = sanitizeCrashReportCore(notes, redactPath)
  if (!strict.includes(REDACTED_PATH) || hasSecretBeforePath(notes)) {
    return truncateCrashReportString(strict, limit)
  }

  const kept: string[] = []
  const scanContext = createPathContextScanner()
  const raw = sanitizeCrashReportCore(notes, (path, ...args) => {
    const carried = carryOverSplit(path)
    if (carried !== null) {
      return carried
    }
    const [offset, input] = replaceOffsetAndInput(args)
    const { tokenHasScheme, expectedOuterCloser } = scanContext(input, offset)
    const defaultRedacted = redactPath(path, ...args)
    if (defaultRedacted !== REDACTED_PATH || tokenHasScheme) {
      return defaultRedacted
    }
    const prevChar = offset > 0 ? input[offset - 1]! : ''
    const start = gluedProseStart(path, prevChar, expectedOuterCloser)
    if (start === -1) {
      return defaultRedacted
    }
    const prose = path.slice(start)
    const id = kept.length
    kept.push(prose)
    return tagSplitProse(id, prose)
  })
  if (kept.length === 0) {
    return truncateCrashReportString(strict, limit)
  }
  return truncateCrashReportString(verifyAndUnwrapSplitProse(raw, strict, kept) ?? strict, limit)
}
