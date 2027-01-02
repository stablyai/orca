import { escapeRegex } from '../text/regex-escaping'

// Why: --crlf lets $ match before CRLF, but the default engine rejects a CR (\r, or \x, \u or \U of 0x0D) and PCRE2's CRLF mode
// never matches $ between CR and LF (\cM, octal \015 or \o{15}, \N{U+000D}); it also changes \z and (?-m) on LF files.
// An escape follows an odd run of backslashes, and (?x) allows whitespace inside it.
const CRLF_INCOMPATIBLE_REGEX =
  /\r|\(\s*\?[\w\s]*-[\w\s]*m|(?<!\\)(?:\\\\)*\\(?:[rz]|c\s*m|0*15(?!\d)|o\s*\{[\s0]*15\s*\}|(?:[xu]\s*\{|N\s*\{\s*U\+)[\s0]*d\s*\}|(?:x\s*0|u(?:\s*0){3}|u(?:\s*0){7})\s*d)/i

// Comments, (?x), \Q, \c, set operations and nested brackets can change what a class holds.
const UNCERTAIN_CLASS_SYNTAX = /\(\s*\?(?:#|[\w^\s-]*x)|\\Q|(?<!\\)(?:\\\\)*\\c|--|&&|~~/
const ESCAPE_OR_SIMPLE_CLASS = /\\[^]|\[(?!\^?\])(\^?)(?:\\[^]|[^\\[\]])+\]/g

/** A negated class that names CR never matches one, so it cannot conflict with --crlf. */
function withoutSimpleNegatedClasses(query: string): string {
  const uncertain =
    UNCERTAIN_CLASS_SYNTAX.test(query) || query.replace(ESCAPE_OR_SIMPLE_CLASS, '').includes('[')
  return uncertain
    ? query
    : query.replace(ESCAPE_OR_SIMPLE_CLASS, (token, negated) => (negated ? '[^]' : token))
}

/** The rg flags and pattern for a query; a query that names a line break also matches CRLF ones. */
export function ripgrepPatternArgs(
  query: string,
  useRegex: boolean | undefined,
  wholeWord?: boolean
): { modeArgs: string[]; pattern: string } {
  if (!useRegex) {
    return wholeWord ? wholeWordTextArgs(query) : { modeArgs: ['--fixed-strings'], pattern: query }
  }
  const portable = withPortableCodePoints(query)
  const crlf =
    query.includes('$') && !CRLF_INCOMPATIBLE_REGEX.test(withoutSimpleNegatedClasses(query))
  const multiline = multilineRegex(portable)
  if (multiline?.crossesLines) {
    return { modeArgs: ['--engine', 'auto', '--multiline'], pattern: multiline.pattern }
  }
  const lineArgs = [...(multiline ? ['--multiline'] : []), ...(crlf ? ['--crlf'] : [])]
  // Why: auto picks PCRE2 only when the default engine rejects the regex (look-around, backrefs).
  return { modeArgs: ['--engine', 'auto', ...lineArgs], pattern: portable }
}

/** What rg counts as part of a word, its Unicode `\w`. */
const WORD_CHARACTER = '[\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}]'

// Why: --word-regexp wants a non-word character on both sides, so `total(` misses `total(items)`. As in the
// editor's Find, only an end of the query that is part of a word has to be the end of a word.
function wholeWordTextArgs(query: string): { modeArgs: string[]; pattern: string } {
  const startsInWord = new RegExp(`^${WORD_CHARACTER}`, 'u').test(query)
  const endsInWord = new RegExp(`${WORD_CHARACTER}$`, 'u').test(query)
  if ((startsInWord && endsInWord) || query.includes('\n')) {
    return { modeArgs: ['--word-regexp', '--fixed-strings'], pattern: query }
  }
  const start = startsInWord ? '\\b{start-half}' : ''
  const end = endsInWord ? '\\b{end-half}' : ''
  return { modeArgs: [], pattern: `${start}${escapeRegex(query)}${end}` }
}

/** Spells `\u00e9` as `\x{00e9}`: PCRE2 rejects \u and \U, and rg's default engine reads both alike. */
function withPortableCodePoints(query: string): string {
  return query.replace(
    /\\(?:Q[^]*?(?:\\E|$)|u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|U\{([\da-fA-F]+)\}|U([\da-fA-F]{8})|[^])/g,
    (escape, ...hex: (string | undefined)[]) => {
      const digits = hex.slice(0, 4).find((value) => value !== undefined)
      return digits === undefined ? escape : `\\x{${digits}}`
    }
  )
}

// Every spelling of LF that rg's engines accept, once \u and \U are spelled \x.
const LINE_FEED_ESCAPE = /\\(?:n|c[jJ]|012|o\{0*12\}|x0[aA]|x\{0*[aA]\}|N\{U\+0*[aA]\})/y
// (?s) only exists to let . match a line break.
const DOT_MATCHES_LINE_BREAK = /\(\?[a-zA-Z]*s[a-zA-Z]*(?:-[a-zA-Z]*)?[:)]/y
const ANY_CHARACTER_CLASS = /\[(?:\\s\\S|\\S\\s|\\w\\W|\\W\\w|\\d\\D|\\D\\d)\]/y
// Backtracking over a whole file can time out, and a greedy class returns the whole file as one record.
const TOO_COSTLY_ACROSS_LINES = new RegExp(
  String.raw`\\[1-9gk]|\(\?(?:<?[=!]|P[=>]|[>(&R]|[+-]?\d)|${ANY_CHARACTER_CLASS.source}\)*(?:[*+]|\{\d+,\})(?!\?)`,
  'y'
)

// PCRE2 reads \Q...\E as literal text and skips (?#...); a POSIX class ends with a `]` of its own.
const QUOTED_TEXT_OR_COMMENT = /\\Q[^]*?(?:\\E|$)|\(\?#[^)]*\)/y
const POSIX_CLASS = /\[:\^?\w+:\]/y

function matchAt(pattern: RegExp, text: string, index: number): string | undefined {
  pattern.lastIndex = index
  return pattern.exec(text)?.[0]
}

/** `query` rewritten for rg --multiline, or null when it can be searched line by line. */
function multilineRegex(query: string): { pattern: string; crossesLines: boolean } | null {
  let pattern = ''
  let namesLineBreak = false
  let namesFileStart = false
  let hasAnyCharacterClass = false
  let tooCostlyAcrossLines = false
  let classStart = -1
  let negatedClass = false
  let previousToken = ''
  for (let index = 0; index < query.length; index += 1) {
    const ch = query[index]
    const lineFeed = matchAt(LINE_FEED_ESCAPE, query, index)
    const token =
      lineFeed ??
      matchAt(classStart === -1 ? QUOTED_TEXT_OR_COMMENT : POSIX_CLASS, query, index) ??
      (ch === '\\' ? query.slice(index, index + 2) : ch)
    const isLineBreak = lineFeed !== undefined
    const tokenStart = index
    index += token.length - 1
    if (classStart !== -1) {
      namesLineBreak ||= isLineBreak && !negatedClass
      if (token === ']' && index > classStart) {
        classStart = -1
      }
      pattern += token
    } else if (isLineBreak) {
      namesLineBreak = true
      // An explicit \r\n already names the CR.
      pattern += previousToken === '\\r' ? '\\n' : '(?:\\r?\\n)'
    } else {
      // Line by line, \A would match at the start of every line.
      namesFileStart ||= token === '\\A'
      // \R already matches CRLF, and only PCRE2 has it.
      namesLineBreak ||=
        token === '\\R' ||
        (token === '(' && matchAt(DOT_MATCHES_LINE_BREAK, query, index) !== undefined)
      hasAnyCharacterClass ||=
        token === '[' && matchAt(ANY_CHARACTER_CLASS, query, index) !== undefined
      tooCostlyAcrossLines ||= matchAt(TOO_COSTLY_ACROSS_LINES, query, tokenStart) !== undefined
      if (token === '[') {
        negatedClass = query[index + 1] === '^'
        // A `]` that comes first is a member, not the end.
        classStart = index + (negatedClass ? 2 : 1)
      }
      // --crlf cannot be combined with a pattern that names CR.
      pattern += token === '$' ? '(?:\\r?$)' : token
    }
    previousToken = token
  }
  const crossesLines = namesLineBreak || (hasAnyCharacterClass && !tooCostlyAcrossLines)
  return crossesLines || (namesFileStart && !tooCostlyAcrossLines)
    ? { pattern, crossesLines }
    : null
}
