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
const LEADING_CD = new RegExp(`^\\s*cd[ \\t]+(?:${CD_QUOTED}|${CD_PATH})\\s*(?:&&|;|\\n|$)\\s*`)
const ASSIGNMENT_NAME = /^\s*(?:export\s+)?[A-Za-z_]\w*=/

/** The command with one leading `NAME=value` dropped, the value read past quotes and nested `$(…)`,
 *  with any `;` or `&&` after it; unchanged when it doesn't start with one. */
function withoutLeadingAssignment(text: string): string {
  const name = ASSIGNMENT_NAME.exec(text)
  if (!name) {
    return text
  }
  let depth = 0
  let quote: string | null = null
  let at = name[0].length
  for (; at < text.length; at++) {
    const char = text[at]!
    if (char === '\\' && quote !== "'") {
      at++
    } else if (quote) {
      quote = char === quote ? null : quote
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '(') {
      depth++
    } else if (char === ')') {
      depth = Math.max(0, depth - 1)
    } else if (depth === 0 && /[\s;&|]/.test(char)) {
      break
    }
  }
  return text.slice(at).replace(/^\s*(?:;|&&)?\s*/, '')
}

// Remainders with no runnable command word (blank, trailing clip ellipsis, bare operators, or comment only).
const NO_COMMAND_WORD = /^(?:[…&;|\s]*(?:#.*)?)?$/

// Joins lines continued with a backslash; a path's own trailing backslash has no space before it.
const LINE_CONTINUATION = /[ \t]\\\r?\n\s*/g

/** A command cut to what it runs: no leading `cd` or variable assignments, and its first line only. */
export function nativeChatTidyCommand(command: string): string {
  let text = command.replace(LINE_CONTINUATION, ' ').trim()
  const firstLine = text.split('\n', 1)[0]!.trim()
  for (let previous = ''; previous !== text;) {
    previous = text
    text = withoutLeadingAssignment(text.replace(LEADING_CD, ''))
  }
  const tidied = text.trim().split('\n', 1)[0]!.trim()
  return tidied && !NO_COMMAND_WORD.test(tidied) ? tidied : firstLine
}
