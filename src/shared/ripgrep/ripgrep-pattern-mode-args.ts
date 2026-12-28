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
  const multiline = multilineRegex(portable)
  if (multiline !== null) {
    return { modeArgs: ['--engine', 'auto', '--multiline'], pattern: multiline }
  }
  const crlf = query.includes('$') && !CRLF_INCOMPATIBLE_REGEX.test(query)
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
const INLINE_FLAGS = /\(\?(\^?[a-zA-Z]*)(?:-([a-zA-Z]*))?([:)])/y
const EXTENDED_COMMENT = /#[^\n]*/y
const ANY_CHARACTER_CLASS = /\[(?:\\s\\S|\\S\\s|\\w\\W|\\W\\w|\\d\\D|\\D\\d)\]/y

// PCRE2 reads \Q...\E as literal text; a POSIX class ends with a `]` of its own.
const PCRE_LITERAL = /\\Q[^]*?(?:\\E|$)|\\c[ -~]|\((?:\?#|\*[A-Z]*:)[^)]*(?:\)|$)/y
// A PCRE2 callout string may contain parentheses and doubles its closing delimiter to escape it.
const CALLOUT = /\(\?C(?:\{(?:[^}]|}})*}|(["'^%#$`])(?:(?!\1)[^]|\1\1)*\1)\)/y
const POSIX_CLASS = /\[:\^?\w+:\]/y

function matchAt(pattern: RegExp, text: string, index: number): string | undefined {
  pattern.lastIndex = index
  return pattern.exec(text)?.[0]
}

/** `query` rewritten for rg --multiline, or null when it names no line break to match. */
function multilineRegex(query: string): string | null {
  let pattern = ''
  let namesLineBreak = false
  let classStart = -1
  let negatedClass = false
  let previousToken = ''
  let extended = false
  const outerModes: boolean[] = []
  for (let index = 0; index < query.length; index += 1) {
    const ch = query[index]
    const lineFeed = matchAt(LINE_FEED_ESCAPE, query, index)
    let token =
      lineFeed ??
      (extended && ch === '#' && classStart === -1
        ? matchAt(EXTENDED_COMMENT, query, index)
        : undefined) ??
      (ch === '(' && classStart === -1 ? matchAt(CALLOUT, query, index) : undefined) ??
      matchAt(classStart === -1 ? PCRE_LITERAL : POSIX_CLASS, query, index) ??
      (ch === '\\' ? query.slice(index, index + 2) : ch)
    const isLineBreak = lineFeed !== undefined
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
      // \R already matches CRLF, and only PCRE2 has it.
      namesLineBreak ||= token === '\\R'
      if (token === '(') {
        INLINE_FLAGS.lastIndex = index
        const flags = INLINE_FLAGS.exec(query)
        // (?x) lasts to the end of the enclosing group, (?x:...) only to its own closing parenthesis.
        if (flags?.[3] !== ')') {
          outerModes.push(extended)
        }
        if (flags) {
          namesLineBreak ||= flags[1].includes('s')
          extended =
            !flags[2]?.includes('x') &&
            (flags[1].includes('x') || (extended && !flags[1].startsWith('^')))
          token = flags[0]
          index += token.length - 1
        }
      } else if (token === ')') {
        extended = outerModes.pop() ?? false
      } else if (token === '[') {
        namesLineBreak ||= matchAt(ANY_CHARACTER_CLASS, query, index) !== undefined
        negatedClass = query[index + 1] === '^'
        // A `]` that comes first is a member, not the end.
        classStart = index + (negatedClass ? 2 : 1)
      }
      // --crlf cannot be combined with a pattern that names CR.
      pattern += token === '$' ? '(?:\\r?$)' : token
    }
    previousToken = token
  }
  return namesLineBreak ? pattern : null
}
