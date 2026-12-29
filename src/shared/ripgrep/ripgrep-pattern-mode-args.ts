// Why: --crlf lets $ match before CRLF, but the default engine rejects a CR (\r, or \x, \u or \U of 0x0D) and PCRE2's CRLF mode
// never matches $ between CR and LF (\cM, octal \015 or \o{15}, \N{U+000D}); it also changes \z and (?-m) on LF files.
// An escape follows an odd run of backslashes, and (?x) allows whitespace inside it.
const CRLF_INCOMPATIBLE_REGEX =
  /\r|\(\s*\?[\w\s]*-[\w\s]*m|(?<!\\)(?:\\\\)*\\(?:[rz]|c\s*m|0*15(?!\d)|o\s*\{[\s0]*15\s*\}|(?:[xu]\s*\{|N\s*\{\s*U\+)[\s0]*d\s*\}|(?:x\s*0|u(?:\s*0){3}|u(?:\s*0){7})\s*d)/i

/** The rg flags and pattern for a query; a query that names a line break also matches CRLF ones. */
export function ripgrepPatternArgs(
  query: string,
  useRegex: boolean | undefined
): { modeArgs: string[]; pattern: string } {
  if (!useRegex) {
    return { modeArgs: ['--fixed-strings'], pattern: query }
  }
  const portable = withPortableCodePoints(query)
  const { multiline, crlfCheck } = analyzeRegex(portable)
  if (multiline !== null) {
    return { modeArgs: ['--engine', 'auto', '--multiline'], pattern: multiline }
  }
  const crlf = query.includes('$') && !CRLF_INCOMPATIBLE_REGEX.test(crlfCheck)
  // Why: auto picks PCRE2 only when the default engine rejects the regex (look-around, backrefs).
  return { modeArgs: ['--engine', 'auto', ...(crlf ? ['--crlf'] : [])], pattern: portable }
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

// Brackets in PCRE2 quotes and comments are inert. A POSIX class has its own closing bracket.
const QUOTED_TEXT_OR_COMMENT = /\\Q[^]*?(?:\\E|$)|\(\?#[^)]*\)/y
const POSIX_CLASS = /\[:\^?\w+:\]/y

function matchAt(pattern: RegExp, text: string, index: number): string | undefined {
  pattern.lastIndex = index
  return pattern.exec(text)?.[0]
}

function analyzeRegex(
  query: string,
  allowNesting = true
): { multiline: string | null; crlfCheck: string } {
  const mayHaveLineComments = query.includes('#') && /\(\?\^?[a-zA-Z]*x/.test(query)
  let pattern = ''
  let crlfCheck = ''
  let copyFrom = 0
  let namesLineBreak = false
  let hasAnyCharacterClass = false
  let tooCostlyAcrossLines = false
  let classDepth = 0
  let firstMember = 0
  let negatedClass = false
  let canMaskClass = false
  let previousToken = ''
  for (let index = 0; index < query.length; index += 1) {
    const ch = query[index]
    const lineFeed = matchAt(LINE_FEED_ESCAPE, query, index)
    const token =
      lineFeed ??
      matchAt(classDepth === 0 ? QUOTED_TEXT_OR_COMMENT : POSIX_CLASS, query, index) ??
      (ch === '\\' ? query.slice(index, index + 2) : ch)
    const isLineBreak = lineFeed !== undefined
    const tokenStart = index
    index += token.length - 1
    if (classDepth > 0) {
      namesLineBreak ||= isLineBreak && !negatedClass
      // Set operations can remove CR from the excluded set. A prior line's [^ may be in a # comment.
      if (
        (token === previousToken && '-&~'.includes(token)) ||
        (mayHaveLineComments && token.endsWith('\n'))
      ) {
        canMaskClass = false
      }
      if (token === ']' && index > firstMember) {
        classDepth -= 1
        if (canMaskClass) {
          crlfCheck += `${query.slice(copyFrom, firstMember)}]`
          copyFrom = index + 1
        }
      }
      pattern += token
    } else if (isLineBreak) {
      namesLineBreak = true
      // An explicit \r\n already names the CR.
      pattern += previousToken === '\\r' ? '\\n' : '(?:\\r?\\n)'
    } else {
      // \R already matches CRLF, and only PCRE2 has it.
      namesLineBreak ||=
        token === '\\R' ||
        (token === '(' && matchAt(DOT_MATCHES_LINE_BREAK, query, index) !== undefined)
      hasAnyCharacterClass ||=
        token === '[' && matchAt(ANY_CHARACTER_CLASS, query, index) !== undefined
      tooCostlyAcrossLines ||= matchAt(TOO_COSTLY_ACROSS_LINES, query, tokenStart) !== undefined
      // --crlf cannot be combined with a pattern that names CR.
      pattern += token === '$' ? '(?:\\r?$)' : token
    }
    if (token === '[' && (classDepth === 0 || allowNesting)) {
      const negated = query[index + 1] === '^'
      if (classDepth === 0) {
        negatedClass = negated
      }
      // A nested class can invert the exclusion. Keep the entire outer class in the CRLF check.
      canMaskClass = classDepth === 0 && negated
      classDepth += 1
      // A leading ] is a literal at any depth.
      firstMember = index + (negated ? 2 : 1)
    }
    previousToken = token
  }
  // If nested brackets don't balance, rg falls back to PCRE2, where [ inside a class is literal.
  if (classDepth > 0 && allowNesting) {
    return analyzeRegex(query, false)
  }
  const multiline =
    namesLineBreak || (hasAnyCharacterClass && !tooCostlyAcrossLines) ? pattern : null
  return { multiline, crlfCheck: crlfCheck + query.slice(copyFrom) }
}
