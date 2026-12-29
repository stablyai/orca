// How a shell command reads in one row: what it runs, without the setup in front of it.

const SHELL_MARKS = /(?:&&|\|\||[;|<>`]|\$\(|\$\{|^\s*[\w.-]+=|^\s*[~/.])/

/** Shell syntax, an assignment or a path: text a person wouldn't write as a label. */
export function nativeChatLooksLikeCommand(text: string): boolean {
  return SHELL_MARKS.test(text)
}

// Backslashes pair up; `\"` before `;`/`&&` closes the quote so Windows `"dir\"` paths still cut.
const CD_QUOTED = /"(?:[^"\\]|\\\\|\\"(?!\s*(?:&&|;))|\\(?!["\\]))*\\?"/.source
// `\X` escapes any non-space X and quotes stay whole, so a path never crosses an unescaped operator;
// Windows `dir\` may end before a space, or right before `;`/`&&` and a space.
const CD_PATH = /(?:[^\s;&|\\"']|"[^"]*"|'[^']*'|\\\S|\\ (?![\s;&|]))+(?:\\(?=\s|(?:;|&&)\s))?/
  .source
const LEADING_CD = new RegExp(
  `^\\s*cd[ \\t]+(?:('[^']*')|(${CD_QUOTED})|${CD_PATH})\\s*(?:&&|;|\\n)\\s*`
)
const ASSIGNMENT_NAME = /^\s*(?:export\s+)?[A-Za-z_]\w*=/
// Joins lines continued with a backslash; a path's own trailing backslash has no space before it.
export const LINE_CONTINUATION = /[ \t]\\\r?\n[ \t]*/g

// A whole setup line only. Keep substitutions, redirects and other executable syntax in view.
const PLAIN_ASSIGNMENT_LINE =
  /^(?:export[ \t]+)?[A-Za-z_]\w*=(?:[\w./:$@%+~-]*|"[\w./:$@%+~ -]*"|'[^'\r\n]*')[ \t]*(?:\r?\n\s*|$)/

// A comment, or `set` with nothing but plain options, on its way to the real command.
const SETUP_LINE =
  /^(?:#.*(?:\r?\n|$)|set(?:[ \t]+[-+]\w+(?:[ \t]+[a-z]+)?)+[ \t\r]*(?:&&|;|\n)|\\\r?\n)\s*/

function leadingPlainCd(text: string): string | undefined {
  const match = LEADING_CD.exec(text)
  if (!match) {
    return
  }
  const [, singleQuoted, doubleQuoted] = match
  // Only a wholly single-quoted path rules out substitutions in both bash and PowerShell.
  const runsCode = doubleQuoted ? /`|\$\(/ : /[`<>(]/
  return singleQuoted || !runsCode.test(match[0]) ? match[0] : undefined
}

/** A trimmed script without its leading plain `cd`s, comments, `set` and assignment lines; empty when it is only those. */
export function withoutLeadingSetup(script: string): string {
  let text = script
  for (;;) {
    const skipped =
      leadingPlainCd(text) ?? (SETUP_LINE.exec(text) ?? PLAIN_ASSIGNMENT_LINE.exec(text))?.[0]
    if (!skipped) {
      return text
    }
    text = text.slice(skipped.length)
  }
}

/** The command with one leading `NAME=value` dropped, the value read past quotes, backticks and
 *  nested `$(…)`, with any `;` or `&&` after it; unchanged when it doesn't start with one. */
function withoutLeadingAssignment(text: string): string {
  const name = ASSIGNMENT_NAME.exec(text)
  if (!name) {
    return text
  }
  const outerQuotes: (string | null)[] = []
  let quote: string | null = null
  let at = name[0].length
  for (; at < text.length; at++) {
    const char = text[at]!
    if (char === '\\' && quote !== "'") {
      at++
    } else if (quote === '"' && char === '$' && text[at + 1] === '(') {
      outerQuotes.push(quote)
      quote = null
      at++
    } else if ((quote === null || quote === '"') && char === '`') {
      outerQuotes.push(quote)
      quote = '`'
    } else if (quote === '`' && char === '`') {
      quote = outerQuotes.pop() ?? null
    } else if (quote) {
      quote = char === quote ? null : quote
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '(') {
      outerQuotes.push(null)
    } else if (char === ')') {
      quote = outerQuotes.pop() ?? null
    } else if (outerQuotes.length === 0 && /[\s;&|]/.test(char)) {
      break
    }
  }
  return text.slice(at).replace(/^\s*(?:;|&&)?\s*/, '')
}

// Remainders with no runnable command word (blank, trailing clip ellipsis, bare operators, or comment only).
const NO_COMMAND_WORD = /^(?:[…&;|\s]*(?:#.*)?)?$/

/** A command cut to what it runs: no leading setup lines, `cd … &&` or variable assignments, and its first line only, continuations joined. */
export function nativeChatTidyCommand(command: string): string {
  const script = command.trim()
  const firstLine = (withoutLeadingSetup(script) || script)
    .replace(LINE_CONTINUATION, ' ')
    .split('\n', 1)[0]!
    .trim()
  let text = firstLine
  for (let previous = ''; previous !== text;) {
    previous = text
    const cd = leadingPlainCd(text)
    text = withoutLeadingAssignment(cd ? text.slice(cd.length) : text)
  }
  const tidied = text.trim()
  return tidied && !NO_COMMAND_WORD.test(tidied) ? tidied : firstLine
}
