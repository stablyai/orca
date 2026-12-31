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
function isMathDelimiterSpace(char: string | undefined): boolean {
  return char === undefined || /^[ \t\r\n]$/.test(char)
}

/** Chinese, Japanese and Korean text, with its marks, quotes and dashes: no space parts it from a `$`. */
const CJK_TEXT = /[\u2010-\u2027\u2E80-\uD7FF\uF900-\uFFEF]/

/** A `$` before whitespace, or a price suffix after a digit (`100$,`), does not open math. Opening
 *  brackets, `_` and a TeX command's `\` after the digit still start math (`2$(x)$`, `3$\pi$`). */
export function rejectsSingleDollarOpen(
  previous: string | undefined,
  next: string | undefined
): boolean {
  return (
    isMathDelimiterSpace(next) ||
    (next !== undefined &&
      isDigit(previous?.charCodeAt(0) ?? -1) &&
      (CJK_TEXT.test(next) || (/\p{P}/u.test(next) && !'([{_\\'.includes(next))))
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

// A name or path before the next variable, as in `$HOME/bin:$PATH` or `$USER@$HOST`.
const SHELL_VARIABLE = /^(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*(?::[-+=?][^{}\s]*)?\})(?:\/[^$\r\n]*)?[:@]$/
const NAME_AFTER_MARK = /(?:\\?[_*])+[A-Za-z0-9]/y
const SHELL_ARGUMENT = /^(?:[A-Za-z_]\w*|\{[^}\n]+\}|@)(?:[./:-][^"\n]*)?"./s
const VARIABLE_BEFORE_PROSE =
  /^\w{2,}\s+"$|^(?:\w+|\{\w+\})(?:[:./@]\S*)?(?:[.,;:)]\s|\s+(?:--?\w|[\p{L}\d.]+[:;,]?\s|[A-Z_]\w*=|\\?[*~\p{Ps}]))/u
const PROSE_BEFORE_MATH = /(?:[:="]|\sO\(|[\s\\*~\p{Ps}][*~\p{Ps}\p{Sm}-])$/u

function isShellArgument(
  variable: string,
  before: string | undefined,
  next: string,
  startsName: boolean
): boolean {
  return (
    SHELL_ARGUMENT.test(variable) ||
    (startsName && before === '@' && /^[A-Za-z_]\w*=$/.test(variable)) ||
    (startsName && before === '"' && /^[A-Z_]\w*"$/.test(variable)) ||
    (/[\p{L}_@{(\\]/u.test(next) &&
      VARIABLE_BEFORE_PROSE.test(variable) &&
      PROSE_BEFORE_MATH.test(variable))
  )
}

// A double quote can be a prime in math or a shell argument boundary.
function isQuotedMathExpression(body: string, before: string | undefined, next: string): boolean {
  if (
    !/[\p{L}\p{N}\p{Pe}]['"′″]+$/u.test(body) ||
    !/"\s*(?:[-\p{Sm}!^*/(,]|\\(?!(?:\\\\)*[[\]]))/u.test(body)
  ) {
    return false
  }
  const quotedPair =
    (body.endsWith('"') || body.endsWith("'")) &&
    /[A-Za-z_{(@*#?!$\\-]/.test(next) &&
    (before === '"' || (body.endsWith('"') && /"(?:\s+[-+]\S|[-/.]\w{2}|\\+[a-z]"$)/i.test(body)))
  return !quotedPair
}

/** A single `$` cannot close math after whitespace, before a digit or where it starts a variable or route param. */
export function singleDollarRejection(
  body: string,
  next: string | undefined,
  before: string | undefined
): boolean | 'checkName' {
  const previous = body.at(-1)
  const code = next?.charCodeAt(0) ?? -1
  if (!previous || isMathDelimiterSpace(previous) || isDigit(code)) {
    return true
  }
  if (!next) {
    return false
  }
  const name = isAsciiLetter(code) || next === '_' || next === '{'
  if (name && ('./('.includes(previous) || CJK_TEXT.test(previous))) {
    return true
  }
  const pair =
    (name || next === '\\' || next === '*') &&
    body.length > 2 &&
    (previous === ':' || previous === '@')
  const argument =
    (before !== undefined && ':@"/='.includes(before)) ||
    (previous === '"' && /"\s+(?:[-+>][^"\s]*\s+)?"$/.test(body))
  if (argument && next === '\\' && CJK_TEXT.test(previous) && /^\w+/.test(body)) {
    return true
  }
  if (!pair && !argument) {
    return false
  }
  // Rich Markdown escapes punctuation in table cells and can save _NAME_ as *NAME*.
  const unescaped = body.includes('\\_') ? body.replaceAll('\\_', '_') : body
  const variable = unescaped.replace(/^(\{?_*)\*+(\w+)\*+/, '$1_$2_')
  if (pair && SHELL_VARIABLE.test(variable) && !/\\[^`*_[\]~]/.test(variable)) {
    // The next mark can close emphasis around math or start an emphasized variable.
    return next === '_' || next === '*' || next === '\\' ? 'checkName' : true
  }
  return (
    argument &&
    isShellArgument(variable, before, next, name) &&
    !isQuotedMathExpression(unescaped, before, next) &&
    !isFinishedExpression(body)
  )
}

export function rejectsSingleDollarClose(
  body: string,
  text: string,
  close: number,
  before: string | undefined
): boolean {
  const rejection = singleDollarRejection(body, text[close + 1], before)
  if (rejection !== 'checkName') {
    return rejection
  }
  NAME_AFTER_MARK.lastIndex = close + 1
  return NAME_AFTER_MARK.test(text)
}

/** `\[1, 2\]` is an escaped citation, not display math. */
export function isCitationBracketMath(opener: string, body: string): boolean {
  return opener === '\\[' && /^[\d\s,]+$/.test(body)
}
