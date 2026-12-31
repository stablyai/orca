import type { AgentStartupShell } from '../../agent-launch/startup/tui-agent-startup-shell'
import { trackArithmetic } from './terminal-quick-command-arithmetic'

// Matches quoted text first, so that a `#` line inside a string is kept; `#>` closes a PowerShell comment.
const QUOTED_TEXT_OR_COMMENT_LINE_RE =
  /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|^[^\S\n]*(#)(?!>).*$/gm
// After a command, `#` needs a blank: `#word` is an argument in default zsh, and `|#` can be part of a pattern.
const HASH_COMMENT_START_RE = /#(?:(?<=^\s*#)(?!>)|(?<=(?<!\\)(?:\\\\)*[ \t;&]#)(?=[ \t#]|$))/y
// On PowerShell, escapes use `` ` `` rather than `\` (so `C:\` does not escape a blank) and comments
// can also start right after operators, braces, parens or quotes.
const WINDOWS_HASH_COMMENT_START_RE =
  /#(?:(?<=^\s*#)(?!>)|(?<=(?<!`)(?:``)*[ \t;&|(){}"']#)(?=[ \t#]|$))/y
const WINDOWS_BLOCK_COMMENT_START_RE = /<#(?<=(?:^|(?<!`)(?:``)*[ \t;|&({)},="'])<#)/y
const WINDOWS_QUOTED_ARGUMENT_START_RE = /["'](?<=(?:^|(?<!`)(?:``)*[ \t;&|(){},])["'])/y
// PowerShell passes everything after a separate `--%` on as text.
const WINDOWS_STOP_PARSING_RE = /(?<=\s)--%(?=\s|$)/y
const ENDS_WITH_ESCAPE_RE = /(?<!\\)(?:\\\\)*\\$/
const ENDS_WITH_BACKTICK_ESCAPE_RE = /(?<!`)(?:``)*`$/
const ENDS_WITH_WINDOWS_CONTINUATION_RE = /(?<!`)(?:``)*[ \t]`$/
const THEN_KEYWORD_RE = /(?:^|[;&|(])[^\S\n]*then\b/m
// Shell grammar rejects `;` after an unescaped operator, or after a word that opens a block.
const ENDS_WITH_OPERATOR_RE = /(?<!\\)(?:\\\\)*[|&;]$/
const ENDS_WITH_BLOCK_OPENER_RE =
  /(?:^|(?<!\\)(?:\\\\)*[;&|(])\s*(?:then|do|[{(])$|\)\s*[{(]$|\$\($/
// Longer forms of the rule above, such as `if ! {`. A word after `>&` or `>|` is a file name.
const ENDS_WITH_KEYWORD_BLOCK_OPENER_RE =
  /(?:^|(?<!\\)(?:\\\\)*(?:[;(]|(?<![<>])[&|]))\s*(?:(?:then|do|else|if|elif|while|until|time|!)\s+)*(?:then|do|if|elif|while|until|function\s+[^\s()]+\s+\{|[{(])$/
const ENDS_WITH_ELSE_RE = /(?:^|(?<!\\)(?:\\\\)*[;&|(])\s*else$/
const FISH_END_RE = /(?:^|[;&|(])[^\S\n]*end(?=[\s;&|)]|$)/m
const ESAC_RE = /(?:^|[;&|()])[^\S\n]*esac(?=[\s;&|)`]|$)/m
const CASE_OR_ESAC_RE =
  /(?:^|[;&|(){`])\s*(?:(?:then|do|else|if|elif|while|until|time|!)\s+)*(case(?=\s)|esac(?=[\s;&|)`]|$))/g
// `[[` opens a conditional only at command position, and `]]` closes it only as its own word (bash/zsh).
const DOUBLE_BRACKET_OPEN_RE =
  /(?:^|(?<!\\)(?:\\\\)*[;&|()`]|(?<![^\s;&|()`])\{)\s*(?:(?:then|do|else|if|elif|while|until|time|!)\s+)*\[\[(?=\s|$)/g
// In double quotes, `'` is text in a default such as `${x:-it's}`. Bash reads it as a quote in every pattern,
// but zsh reads `${x//'/}` as text, so a pattern can be misread for zsh.
const PARAMETER_DEFAULT_START_RE = /\$\{\w+(?:\[[^\]]*\])?:?[-+=?]/y
const DOUBLE_BRACKET_CLOSE_RE = /(?<=^|[\s)])\]\](?=[\s;&|)<>`]|$)/y
const OPENS_CASE_RE = /(?:^|[;&|({])\s*(?:(?:then|do|else)\s+)?case\s(?:(?!\sin\s).)*\sin$/
// `for x`, `select x` or `case x` with its `in` on the next line. Stops at a later `; case`, which matches itself.
const IN_ON_NEXT_LINE_RE =
  /(?:^|[;&|(]|\(\))\s*(?:(?:then|do|else|if|elif|while|until|time|!|\{)\s+)*(?:(?:for|select)\s+\w+|(case)\s(?:(?!\sin\s|[;&|(]\s*case[^\S\n]).)+)\nin(?=[\s;]|$)/
const ENDS_WITH_BACKTICK_RE = /(?<!\\)(?:\\\\)*`$/
const ENDS_CASE_BRANCH_RE = /(?<!\\)(?:\\\\)*;(?:;&?|&)$/
const CASE_PATTERN_RE = /^(?!esac\b)(?:in\s+)?\(?[^()]*\)$/
// zsh runs `function f` and a `(` below it as two commands. PowerShell's `[Console]::Clear()` is a call, not a header.
const FUNCTION_BODY_ON_NEXT_LINE_RE =
  /^(?:function\s+[^\s()]+\n\{|(?:function\s+)?[^\s()'"$=[{]+\s*\(\)\n[{(])/
// As an argument, `x=(` is text and a command substitution in fish, PowerShell or cmd.
const BEFORE_ARRAY_RE =
  /(?:^|[;&|(){])\s*(?:(?:then|do|else)\s+)?(?:(?:declare|typeset|local|readonly)\s(?:[^;&|()]*\s)?)?[A-Za-z_]\w*\+?=(?=\()/g
const QUOTED_TEXT_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g
const WINDOWS_QUOTED_TEXT_RE = /<#[\s\S]*?(?:#>|$)|`[\s\S]|'[^']*'|"(?:`[\s\S]|[^"`])*"/g

// `<<EOF`, `<<-'EOF'`, `<<\EOF` or `<<E'OF'`, but not `<<<`.
const HERE_DOCUMENT_START_RE =
  /<<(?<!<<<)(?!<)(-?)[ \t]*((?:'[^']*'|"[^"]*"|\\.|[^\s;&|<>()'"`\\])+)/y
const HERE_DOCUMENT_WORD_QUOTE_RE = /'([^']*)'|"([^"]*)"|\\(.)/g

const QUOTES = new Set<string | undefined>(['"', "'", "$'", '<#'])
// A line break inside `${name:-text}` is text too.
const HOLDS_TEXT = new Set([...QUOTES, '{', '"${'])
const HOLDS_COMMANDS = new Set<string | undefined>([undefined, '(', '((', '`', 'case'])

/**
 * The innermost quote, array, `case` or bracket still open at the end of each line, or `<<` where the
 * next line is the text of a here-document.
 * With `commentStarts`, also records where each line's `#` comment starts and skips the comment.
 * Records where each arithmetic `((` starts; a second pass with them reads it as such.
 */
function findOpenSyntax(
  lines: string[],
  commentStarts?: number[],
  readsQuotedDefaults = false,
  arithmeticStarts = new Set<number>()
): (string | undefined)[] {
  // Innermost last, so commands in an array element's `$(...)` still get their `;`.
  const open: string[] = []
  const parens = trackArithmetic(lines, arithmeticStarts)
  let nextLineStart = 0
  let recordedStarts = commentStarts
  let hereDocumentEnd = -1
  let hereDocuments: HereDocument[] = []
  return lines.map((line, lineIndex) => {
    const lineStart = nextLineStart
    nextLineStart += line.length + 1
    if (lineIndex <= hereDocumentEnd) {
      return lineIndex < hereDocumentEnd ? '<<' : open.at(-1)
    }
    const arrayStarts = new Set(
      Array.from(line.matchAll(BEFORE_ARRAY_RE), (match) => match.index + match[0].length)
    )
    const caseWords = new Map(
      Array.from(line.matchAll(CASE_OR_ESAC_RE), (match) => [
        match.index + match[0].length - 4,
        match[1]
      ])
    )
    const doubleBracketStarts = new Set(
      Array.from(
        line.matchAll(DOUBLE_BRACKET_OPEN_RE),
        (match) => match.index + match[0].length - 2
      )
    )
    let isContinued = false
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index]
      const inside = open.at(-1)
      if (inside === "'" || inside === "$'") {
        if (char === "'") {
          open.pop()
          // Fish reads `\'` here as an escaped quote, so what follows may still be text.
          if (inside === "'" && line[index - 1] === '\\') {
            recordedStarts = undefined
          }
        } else if (char === '\\' && inside === "$'") {
          index += 1
        }
      } else if (char === '\\') {
        index += 1
        isContinued = index === line.length
      } else if (char === '"' || char === '`') {
        if (inside === char) {
          open.pop()
        } else {
          open.push(char)
        }
      } else if (char === '$' && (line[index + 1] === '(' || line[index + 1] === '{')) {
        const isQuotedDefault =
          readsQuotedDefaults && startsQuotedParameterDefault(line, index, inside)
        index += 1
        const isArithmetic = parens.open(open.length, lineStart + index)
        open.push(isQuotedDefault ? '"${' : isArithmetic ? 'arithmetic' : line[index])
      } else if (inside === '"') {
        continue
      } else if (inside === '"${') {
        if (char === '}') {
          open.pop()
        }
      } else if (char === "'") {
        open.push(line[index - 1] === '$' ? "$'" : "'")
      } else if (inside === '{') {
        if (char === '}') {
          open.pop()
        }
      } else if (recordedStarts && startsHashComment(line, index) && !open.includes('`')) {
        // A comment inside backticks ends at the closing one, so it is left in place.
        recordedStarts[lineIndex] = index
        break
      } else if (caseWords.get(index) === 'case' && inside !== 'array') {
        parens.holdsCommands(open.length - 1)
        open.push('case')
      } else if (caseWords.get(index) === 'esac' && inside === 'case') {
        open.pop()
      } else if (inside === '[[' && startsDoubleBracketClose(line, index)) {
        open.pop()
        index += 1
      } else if (doubleBracketStarts.has(index) && HOLDS_COMMANDS.has(inside)) {
        open.push('[[')
        index += 1
      } else if (char === '<' && !open.includes('((') && !open.includes('arithmetic')) {
        // Inside `((`, `<<` shifts a number.
        hereDocuments.push(...readHereDocumentStart(line, index))
      } else if (char === '(') {
        const isArithmetic = parens.open(open.length, lineStart + index, line[index - 1])
        open.push(
          isArithmetic || inside === 'arithmetic'
            ? 'arithmetic'
            : readOpenParenthesis(line, index, inside, arrayStarts)
        )
      } else if (char === ')' && inside !== 'case') {
        open.pop()
        parens.close(open.length, lineStart + index)
      }
    }
    // The text starts below the whole command line; that of a second here-document below the first.
    if (!isContinued && !HOLDS_TEXT.has(open.at(-1))) {
      hereDocumentEnd = hereDocuments.reduce(
        (after, hereDocument) => findHereDocumentEnd(lines, after, hereDocument) ?? after,
        lineIndex
      )
      hereDocuments = []
    }
    return lineIndex < hereDocumentEnd ? '<<' : open.at(-1)
  })
}

function readOpenParenthesis(
  line: string,
  index: number,
  inside: string | undefined,
  arrayStarts: Set<number>
): string {
  // Grouping `(` inside `[[ ... ]]` keeps conditional whitespace rules.
  if (inside === '[[') {
    return '[['
  }
  if (arrayStarts.has(index)) {
    return 'array'
  }
  return inside === '(' && line[index - 1] === '(' ? '((' : '('
}

type HereDocument = { endWord: string; isQuoted: boolean; stripsTabs: boolean }

function readHereDocumentStart(line: string, index: number): HereDocument[] {
  HERE_DOCUMENT_START_RE.lastIndex = index
  const start = HERE_DOCUMENT_START_RE.exec(line)
  if (!start) {
    return []
  }
  const endWord = start[2].replace(HERE_DOCUMENT_WORD_QUOTE_RE, '$1$2$3')
  return [{ endWord, isQuoted: endWord !== start[2], stripsTabs: start[1] === '-' }]
}

/** The line below `after` that ends the here-document; undefined when none does. */
function findHereDocumentEnd(
  lines: string[],
  after: number,
  { endWord, isQuoted, stripsTabs }: HereDocument
): number | undefined {
  const end = lines.findIndex(
    (text, at) =>
      at > after &&
      (stripsTabs ? text.replace(/^\t+/, '') : text) === endWord &&
      // Unquoted text goes on after a `\` at the end of a line.
      (isQuoted || at === after + 1 || !ENDS_WITH_ESCAPE_RE.test(lines[at - 1]))
  )
  return end === -1 ? undefined : end
}

/**
 * The script without its comments, if it has a here-document: that reads the lines below it, so it has
 * no form on one line. Null for all other scripts.
 */
export function readHereDocumentScript(
  lines: string[],
  hostPlatform: NodeJS.Platform | undefined,
  shellFamily?: AgentStartupShell
): string | null {
  const commentStarts: number[] = []
  return isPosixShell(hostPlatform, shellFamily) &&
    findOpenSyntax(lines, commentStarts, true).includes('<<')
    ? lines.map((line, index) => line.slice(0, commentStarts[index])).join('\n')
    : null
}

function isPosixShell(
  hostPlatform: NodeJS.Platform | undefined,
  shellFamily?: AgentStartupShell
): boolean {
  return hostPlatform !== undefined && (hostPlatform !== 'win32' || shellFamily === 'posix')
}

/** PowerShell also reads curly quotes as quotes. Keeps every index. */
function toStraightQuotes(text: string): string {
  return text.replace(/[\u201c-\u201e]/g, '"').replace(/[\u2018-\u201b]/g, "'")
}

/**
 * Windows counterpart to `findOpenSyntax`: PowerShell escapes with `` ` `` rather than `\`, so a
 * trailing backslash in `"C:\"` closes the string instead of escaping `"`, and `<# ... #>` opens a
 * block comment.
 */
function findWindowsOpenSyntax(lines: string[], commentStarts?: number[]): (string | undefined)[] {
  const open: string[] = []
  let quoteStartedArgument = false
  return lines.map((rawLine, lineIndex) => {
    const line = toStraightQuotes(rawLine)
    // The index after a closed quote, `$(...)` or `${...}`, where `#` may still belong to the argument.
    let closedAt = -1
    const openQuote = (quote: string, index: number): void => {
      if (index !== closedAt) {
        quoteStartedArgument = startsWindowsQuotedArgument(line, index)
      }
      open.push(quote)
    }
    const arrayStarts = new Set(
      Array.from(line.matchAll(BEFORE_ARRAY_RE), (match) => match.index + match[0].length)
    )
    const caseWords = new Map(
      Array.from(line.matchAll(CASE_OR_ESAC_RE), (match) => [
        match.index + match[0].length - 4,
        match[1]
      ])
    )
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index]
      const inside = open.at(-1)
      if (inside === '<#') {
        if (char === '#' && line[index + 1] === '>') {
          open.pop()
          index += 1
        }
      } else if (inside === "'") {
        if (char === "'") {
          open.pop()
          closedAt = index + 1
        }
      } else if (char === '`') {
        index += 1
      } else if (char === '"') {
        if (inside === '"') {
          open.pop()
          closedAt = index + 1
        } else {
          openQuote('"', index)
        }
      } else if (char === '$' && (line[index + 1] === '(' || line[index + 1] === '{')) {
        index += 1
        open.push(`$${line[index]}`)
      } else if (inside === '"') {
        continue
      } else if (startsWindowsBlockComment(line, index)) {
        open.push('<#')
        index += 1
      } else if (char === "'") {
        openQuote("'", index)
      } else if (inside === '${') {
        if (char === '}') {
          open.pop()
          closedAt = index + 1
          quoteStartedArgument = false
        }
      } else if (startsWindowsStopParsing(line, index)) {
        break
      } else if (
        commentStarts &&
        (index !== closedAt || quoteStartedArgument) &&
        startsWindowsHashComment(line, index)
      ) {
        commentStarts[lineIndex] = index
        break
      } else if (caseWords.get(index) === 'case' && inside !== 'array') {
        open.push('case')
      } else if (caseWords.get(index) === 'esac' && inside === 'case') {
        open.pop()
      } else if (char === '(') {
        open.push(arrayStarts.has(index) ? 'array' : '(')
      } else if (char === ')' && inside === '$(') {
        open.pop()
        closedAt = index + 1
        quoteStartedArgument = false
      } else if (char === ')' && inside !== 'case') {
        open.pop()
      }
    }
    return open.at(-1)
  })
}

function startsHashComment(line: string, index: number): boolean {
  HASH_COMMENT_START_RE.lastIndex = index
  return HASH_COMMENT_START_RE.test(line)
}

function startsQuotedParameterDefault(
  line: string,
  index: number,
  inside: string | undefined
): boolean {
  if (inside !== '"' && inside !== '"${') {
    return false
  }
  PARAMETER_DEFAULT_START_RE.lastIndex = index
  return PARAMETER_DEFAULT_START_RE.test(line)
}

function startsDoubleBracketClose(line: string, index: number): boolean {
  if (line[index] !== ']') {
    return false
  }
  DOUBLE_BRACKET_CLOSE_RE.lastIndex = index
  return DOUBLE_BRACKET_CLOSE_RE.test(line)
}

function startsWindowsHashComment(line: string, index: number): boolean {
  if (line[index] !== '#') {
    return false
  }
  WINDOWS_HASH_COMMENT_START_RE.lastIndex = index
  return WINDOWS_HASH_COMMENT_START_RE.test(line)
}

function startsWindowsQuotedArgument(line: string, index: number): boolean {
  WINDOWS_QUOTED_ARGUMENT_START_RE.lastIndex = index
  return WINDOWS_QUOTED_ARGUMENT_START_RE.test(line)
}

function startsWindowsStopParsing(line: string, index: number): boolean {
  if (line[index] !== '-') {
    return false
  }
  WINDOWS_STOP_PARSING_RE.lastIndex = index
  return WINDOWS_STOP_PARSING_RE.test(line)
}

function startsWindowsBlockComment(line: string, index: number): boolean {
  if (line[index] !== '<' || line[index + 1] !== '#') {
    return false
  }
  WINDOWS_BLOCK_COMMENT_START_RE.lastIndex = index
  return WINDOWS_BLOCK_COMMENT_START_RE.test(line)
}

function stripHashComments(
  lines: string[],
  isWindowsHost: boolean,
  readsQuotedDefaults = false
): string[] {
  const commentStarts: number[] = []
  if (isWindowsHost) {
    findWindowsOpenSyntax(lines, commentStarts)
  } else {
    findOpenSyntax(lines, commentStarts, readsQuotedDefaults)
  }
  return lines.map((line, index) => line.slice(0, commentStarts[index]))
}

/** Trims a line but keeps a blank escaped at its end, or the escape char would escape the joining `;`. */
function trimEscapedLine(line: string, escapePattern: RegExp): string {
  const trimmed = line.trim()
  return escapePattern.test(trimmed) ? line.trimStart().slice(0, trimmed.length + 1) : trimmed
}

/** Whether each line is only a `case` pattern, such as `a|b)`. */
function findCasePatternLines(lines: string[], opensCase: boolean[]): boolean[] {
  let expectsPattern = false
  return lines.map((line, index) => {
    const isPattern = expectsPattern && CASE_PATTERN_RE.test(line.replace(QUOTED_TEXT_RE, 'x'))
    expectsPattern = opensCase[index] || ENDS_CASE_BRANCH_RE.test(line)
    return isPattern
  })
}

/** A line break inside quotes or `${...}` is text, such as a JSON body, so its line goes on after it. */
function splitOutsideQuotes(script: string): string[] {
  const rawLines = script.split('\n')
  const openSyntax = findOpenSyntax(rawLines, undefined, true)
  // A quote that never closes was misread, such as fish's `\'` in single quotes.
  if (HOLDS_TEXT.has(openSyntax.at(-1))) {
    return rawLines
  }
  const lines: string[] = []
  rawLines.forEach((line, index) => {
    if (index > 0 && HOLDS_TEXT.has(openSyntax[index - 1])) {
      lines[lines.length - 1] += `\n${line}`
    } else {
      lines.push(line)
    }
  })
  return lines
}

/** Joins lines at a trailing `\`. In single quotes it is text, kept when line breaks can be. */
function joinPosixContinuations(lines: string[], keepQuotedLineBreaks: boolean): string {
  const openSyntax = keepQuotedLineBreaks ? findOpenSyntax(lines, undefined, true) : []
  const isMisread = HOLDS_TEXT.has(openSyntax.at(-1))
  return lines
    .map((line, index) =>
      index < lines.length - 1 &&
      ENDS_WITH_ESCAPE_RE.test(line) &&
      (isMisread || openSyntax[index] !== "'")
        ? line.slice(0, -1)
        : `${line}\n`
    )
    .join('')
    .slice(0, -1)
}

/** PowerShell continues at a backtick after an unescaped blank, but in quotes the backtick is text.
 * The next indent goes too: a typed Tab completes. */
function joinWindowsContinuations(lines: string[]): string {
  const openSyntax = findWindowsOpenSyntax(lines)
  // A here-string's body is text, quotes included. Its opener leaves a quote open; 'user@' closes one.
  if (lines.some((line, index) => /@['"]$/.test(line) && QUOTES.has(openSyntax[index]))) {
    return lines.join('\n')
  }
  // After --% a backtick is text too.
  const continues = lines.map(
    (line, index) =>
      index < lines.length - 1 &&
      ENDS_WITH_WINDOWS_CONTINUATION_RE.test(line) &&
      !QUOTES.has(openSyntax[index]) &&
      !/(?:^|\s)--%\s/.test(line)
  )
  return lines
    .map((line, index) => {
      const text = continues[index - 1] ? line.trimStart() : line
      return continues[index] ? text.slice(0, -1) : `${text}\n`
    })
    .join('')
    .slice(0, -1)
}

/** One line that runs the same commands as the saved ones. Pass `keepQuotedLineBreaks` only for a
 * bracketed paste: typed as keys, a break can run the text and a tab can complete a file name. */
export function joinShellLines(
  rawLines: string[],
  hostPlatform: NodeJS.Platform | undefined,
  shellFamily?: AgentStartupShell,
  keepQuotedLineBreaks = false,
  keepsBacktickBreaks = false
): string {
  // Only strip trailing `#` comments when the shell grammar is known: cmd.exe has no `#` comments,
  // Git Bash / WSL use POSIX rules, and PowerShell escapes with `` ` `` instead of `\`.
  const isPowerShell = hostPlatform === 'win32' && shellFamily === 'powershell'
  const isPosixHost = isPosixShell(hostPlatform, shellFamily)
  const script = isPowerShell
    ? stripHashComments(rawLines, true).join('\n')
    : (isPosixHost ? stripHashComments(rawLines, false, keepQuotedLineBreaks) : rawLines)
        .join('\n')
        .replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, (match, comment?: string) =>
          comment ? '' : match
        )
  const continuedScript = isPosixHost
    ? joinPosixContinuations(script.split('\n'), keepQuotedLineBreaks)
    : isPowerShell && !keepsBacktickBreaks
      ? joinWindowsContinuations(script.split('\n'))
      : script
  const lines = (
    isPosixHost && keepQuotedLineBreaks
      ? splitOutsideQuotes(continuedScript)
      : continuedScript.split('\n')
  )
    .map((line) => {
      if (isPosixHost) {
        return trimEscapedLine(line, ENDS_WITH_ESCAPE_RE)
      }
      return isPowerShell ? trimEscapedLine(line, ENDS_WITH_BACKTICK_ESCAPE_RE) : line.trim()
    })
    .filter((line) => line.length > 0)
  const unquotedScript = isPowerShell
    ? toStraightQuotes(script).replace(WINDOWS_QUOTED_TEXT_RE, '')
    : script.replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, '')
  // Fish has no `then`, and reads `else if` as one branch where `else; if` nests.
  const hasThen = THEN_KEYWORD_RE.test(unquotedScript)
  // In fish, `case x in` and `function f` are complete commands.
  const isFish = FISH_END_RE.test(unquotedScript) && !ESAC_RE.test(unquotedScript)
  const readsQuotedDefaults = isPosixHost && keepQuotedLineBreaks
  const arithmeticStarts = new Set<number>()
  if (!isPowerShell) {
    findOpenSyntax(lines, undefined, readsQuotedDefaults, arithmeticStarts)
  }
  const openSyntax = isPowerShell
    ? findWindowsOpenSyntax(lines)
    : findOpenSyntax(lines, undefined, readsQuotedDefaults, arithmeticStarts)
  // PowerShell and cmd have no such headers; a guessed PowerShell can still be a POSIX shell.
  const readsSplitHeaders = shellFamily !== 'cmd' && (!isPowerShell || keepsBacktickBreaks)
  const splitHeaders = lines.map((line, index) =>
    readsSplitHeaders && HOLDS_COMMANDS.has(openSyntax[index])
      ? IN_ON_NEXT_LINE_RE.exec(`${line.replace(QUOTED_TEXT_RE, 'x')}\n${lines[index + 1]}`)
      : null
  )
  const opensCase = lines.map(
    (line, index) =>
      OPENS_CASE_RE.test(line) ||
      splitHeaders[index]?.[1] !== undefined ||
      (line === 'in' && splitHeaders[index - 1]?.[1] !== undefined)
  )
  const casePatternLines = findCasePatternLines(lines, opensCase)
  return lines
    .map((line, index) => {
      if (index === lines.length - 1) {
        return line
      }
      const rejectsSemicolon =
        ENDS_WITH_OPERATOR_RE.test(line) ||
        ENDS_WITH_BLOCK_OPENER_RE.test(line) ||
        (isPosixHost && openSyntax[index] === '(' && /[<>]\($/.test(line)) ||
        (!QUOTES.has(openSyntax[index]) && ENDS_WITH_KEYWORD_BLOCK_OPENER_RE.test(line)) ||
        (hasThen && ENDS_WITH_ELSE_RE.test(line)) ||
        openSyntax[index] === 'array' ||
        openSyntax[index] === '[[' ||
        openSyntax[index] === 'arithmetic' ||
        (!isFish &&
          !QUOTES.has(openSyntax[index]) &&
          (opensCase[index] ||
            splitHeaders[index] !== null ||
            // On an unknown host, a backtick at a line end can be a PowerShell continuation.
            (isPosixHost &&
              !keepsBacktickBreaks &&
              openSyntax[index] === '`' &&
              ENDS_WITH_BACKTICK_RE.test(line)) ||
            casePatternLines[index] ||
            FUNCTION_BODY_ON_NEXT_LINE_RE.test(`${line}\n${lines[index + 1]}`)))
      return `${line}${rejectsSemicolon ? ' ' : '; '}`
    })
    .join('')
}
