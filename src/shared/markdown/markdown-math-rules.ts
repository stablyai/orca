// Chat math delimiter rules shared by desktop's micromark grammar and mobile's markdown-it rule.

/** Untrusted text: \href, \htmlClass and friends stay inert, and sizes/macro expansion are capped. */
export const MARKDOWN_MATH_KATEX_SETTINGS = {
  trust: false,
  maxSize: 20,
  maxExpand: 1000,
  strict: 'ignore'
} as const

/** `\(` is inline-only; `$$` and `\[` close with their mirror, `$` runs with an equal run. */
export function markdownMathCloser(opener: string): string {
  return opener === '\\[' ? '\\]' : opener === '\\(' ? '\\)' : opener
}

/** Only `$$+` and `\[` may display; `$` and `\(` always stay inline. */
export function isDisplayMathOpener(opener: string): boolean {
  return opener !== '$' && opener !== '\\('
}

/** TeX delimiter whitespace: ASCII space, tab and line endings; the end of the text counts too. */
export function isMathDelimiterSpace(char: string | undefined): boolean {
  return char === undefined || /^[ \t\r\n]$/.test(char)
}

/** A single `$` followed by whitespace (`$ 5`) never opens math. Neither does a `$` written after a
 *  number (`100$, …`, `100$/month`) when punctuation other than a TeX `\` follows: that is a price. */
export function rejectsSingleDollarOpen(
  next: string | undefined,
  previous: string | undefined
): boolean {
  return (
    isMathDelimiterSpace(next) ||
    (next !== undefined &&
      next !== '\\' &&
      isDigit(previous?.charCodeAt(0) ?? -1) &&
      /[\p{Pe}\p{Pf}\p{Po}]/u.test(next))
  )
}

/** A number ending at a space or `!):;?` is a price when a bare word follows (`$5 for`), or when a
 *  TeX-free body is no finished expression (`5 (`, `15 /`): the next price or formula cut it off. */
export function isDollarAmount(body: string): boolean {
  if (!/^[0-9][0-9.,]*[ \t\r\n!):;?]/.test(body)) {
    return false
  }
  const hasBareWord = dollarAmountWordScanner()
  for (const char of body) {
    if (hasBareWord(char)) {
      return true
    }
  }
  return !/\\[a-zA-Z]|[\^_]/.test(body) && !isFinishedExpression(body)
}

/** Ends on a term (a letter, digit, closing bracket or one of `!%|°…∞.`) with its brackets nested.
 *  A bare `%` is a TeX comment that would hide the rest, so only `\%` passes. */
function isFinishedExpression(body: string): boolean {
  if (
    !/[\p{L}\p{M}\p{N}\p{Pe}!%|°…∞.]$/u.test(body) ||
    body.replace(/\\[\s\S]/g, '').includes('%')
  ) {
    return false
  }
  let depth = 0
  for (const [bracket] of body.matchAll(/[\p{Ps}\p{Pe}]/gu)) {
    depth += /\p{Ps}/u.test(bracket) ? 1 : -1
    if (depth < 0) {
      return false
    }
  }
  return depth === 0
}

/** Takes a `$` body one character at a time and returns true once it starts with an amount and has
 *  a run of 3+ letters outside TeX commands and brace groups (an unclosed `{` runs to the end). */
export function dollarAmountWordScanner(): (char: string) => boolean {
  let lead: 'start' | 'number' | 'amount' | 'notAmount' = 'start'
  let braces = 0
  let command: 'none' | 'escape' | 'name' = 'none'
  let letters = 0
  return (char) => {
    const code = char.charCodeAt(0)
    if (lead !== 'amount') {
      if (lead === 'start') {
        lead = isDigit(code) ? 'number' : 'notAmount'
      } else if (lead === 'number' && !isDigit(code) && char !== '.' && char !== ',') {
        lead = isMathDelimiterSpace(char) || '!):;?'.includes(char) ? 'amount' : 'notAmount'
      }
      return false
    }
    if (command === 'escape') {
      command = isAsciiLetter(code) ? 'name' : 'none'
      return false
    }
    if (command === 'name') {
      if (isAsciiLetter(code)) {
        return false
      }
      command = 'none'
    }
    if (char === '\\') {
      command = 'escape'
    } else if (char === '{') {
      braces++
    } else if (char === '}' && braces > 0) {
      braces--
    } else if (braces === 0 && (isAsciiLetter(code) || (code > 127 && /\p{L}/u.test(char)))) {
      letters++
      return letters >= 3
    }
    letters = 0
    return false
  }
}

const isDigit = (code: number): boolean => code >= 48 && code <= 57
const isAsciiLetter = (code: number): boolean => (code | 32) >= 97 && (code | 32) <= 122

/** Shell variables, prices and route params (`users.$id`, `routes/$slug`, `($locale)`) stay literal:
 *  math rarely ends in `./(` right before a name, so a closer there is a path. */
export function rejectsSingleDollarClose(
  previous: string | undefined,
  next: string | undefined
): boolean {
  const code = next?.charCodeAt(0) ?? -1
  return (
    isMathDelimiterSpace(previous) ||
    isDigit(code) ||
    (previous !== undefined && './('.includes(previous) && (isAsciiLetter(code) || next === '_'))
  )
}

/** `\[1, 2\]` is an escaped citation, not display math. */
export function isCitationBracketMath(opener: string, body: string): boolean {
  return opener === '\\[' && /^[\d\s,]+$/.test(body)
}
