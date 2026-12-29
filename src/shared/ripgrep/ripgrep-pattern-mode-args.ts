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
const INLINE_FLAGS = /\((?:\p{White_Space}|#[^\n]*\n)*\?\^?[a-zA-Z]*(?:-[a-zA-Z]*)?[:)]/uy
const ANY_CHARACTER_CLASS = /\[(?:\\s\\S|\\S\\s|\\w\\W|\\W\\w|\\d\\D|\\D\\d)\]/y
// Backtracking over a whole file can time out, and a greedy class returns the whole file as one record.
const PCRE2_BACKTRACKING = /\\[1-9gk]|\(\?(?:<?[=!]|P[=>]|[>(&R]|[+-]?\d)/y
const GREEDY_ANY_CHARACTER_CLASS = new RegExp(
  String.raw`${ANY_CHARACTER_CLASS.source}\)*(?:[*+]|\{\d+,\})(?!\?)`,
  'y'
)

// Brackets in PCRE2 quotes are inert. A POSIX class has its own closing bracket.
const QUOTED_TEXT = /\\Q[^]*?(?:\\E|$)/y
const POSIX_CLASS = /\[:\^?\w+:\]/y

function matchAt(pattern: RegExp, text: string, index: number): string | undefined {
  pattern.lastIndex = index
  return pattern.exec(text)?.[0]
}

function analyzeRegex(
  query: string,
  allowNesting = true
): { multiline: string | null; crlfCheck: string } {
  // Bound failed (?#...) lookups so a run of unmatched openers never rescans the same suffix.
  const lastParen = query.lastIndexOf(')')
  const extendedScopes: boolean[] = []
  let extended = false
  let needsPCRE2 = false
  let hasNestedClass = false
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
    if (classDepth === 0) {
      const inline = index < lastParen && query.startsWith('(?#', index)
      if (inline || (extended && ch === '#')) {
        needsPCRE2 ||= inline
        const end = query.indexOf(inline ? ')' : '\n', index)
        const next = end === -1 ? query.length : end + 1
        pattern += query.slice(index, next)
        crlfCheck += query.slice(copyFrom, index)
        copyFrom = next
        index = next - 1
        continue
      }
    }
    const lineFeed = matchAt(LINE_FEED_ESCAPE, query, index)
    // Only extended mode skips whitespace and comments between ( and ? in a flag group.
    const flags: string | undefined =
      ch === '(' && classDepth === 0 && (extended || query[index + 1] === '?')
        ? matchAt(INLINE_FLAGS, query, index)
        : undefined
    const token =
      lineFeed ??
      flags ??
      matchAt(classDepth === 0 ? QUOTED_TEXT : POSIX_CLASS, query, index) ??
      (ch === '\\' ? query.slice(index, index + 2) : ch)
    const isLineBreak = lineFeed !== undefined
    const tokenStart = index
    index += token.length - 1
    // Horizontal whitespace escapes require PCRE2 even inside a character class.
    needsPCRE2 ||= token === '\\h' || token === '\\H'
    if (classDepth > 0) {
      namesLineBreak ||= isLineBreak && !negatedClass
      // Set operations can remove CR from the excluded set.
      if (token === previousToken && '-&~'.includes(token)) {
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
      // (?x) changes the current scope, while (?x:...) restores the previous mode at its close.
      if (token === '(' || flags?.endsWith(':')) {
        extendedScopes.push(extended)
      } else if (token === ')') {
        extended = extendedScopes.pop() ?? false
      }
      if (flags) {
        // A skipped comment can itself contain ?, flag letters or a CR escape.
        const marker = flags.lastIndexOf('?')
        if (marker > 1) {
          crlfCheck += query.slice(copyFrom, tokenStart + 1)
          copyFrom = tokenStart + marker
        }
        const [on, off = '']: string[] = flags.slice(marker).split('-')
        extended = on.includes('x') || (extended && !on.includes('^') && !off.includes('x'))
        namesLineBreak ||= on.includes('s')
      }
      namesLineBreak ||= token === '\\R'
      hasAnyCharacterClass ||=
        token === '[' && matchAt(ANY_CHARACTER_CLASS, query, index) !== undefined
      const backtracks = matchAt(PCRE2_BACKTRACKING, query, tokenStart) !== undefined
      needsPCRE2 ||= backtracks || token === '\\R' || token.startsWith('\\Q')
      tooCostlyAcrossLines ||=
        backtracks ||
        (token === '[' && matchAt(GREEDY_ANY_CHARACTER_CLASS, query, index) !== undefined)
      // --crlf cannot be combined with a pattern that names CR.
      pattern += token === '$' ? '(?:\\r?$)' : token
    }
    if (token === '[' && (classDepth === 0 || allowNesting)) {
      const negated = query[index + 1] === '^'
      if (classDepth === 0) {
        negatedClass = negated
      } else {
        hasNestedClass = true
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
  let multiline = namesLineBreak || (hasAnyCharacterClass && !tooCostlyAcrossLines) ? pattern : null
  // PCRE2 also treats [ as literal in balanced classes. Only the multiline rewrite needs its
  // boundaries. Keep the conservative nested-class check when deciding whether to add --crlf.
  if (hasNestedClass && needsPCRE2) {
    multiline = analyzeRegex(query, false).multiline
  }
  return { multiline, crlfCheck: crlfCheck + query.slice(copyFrom) }
}
