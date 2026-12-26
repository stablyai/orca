// Matches quoted text first, so that a `#` line inside a string is kept; `#>` closes a PowerShell comment.
const QUOTED_TEXT_OR_COMMENT_LINE_RE =
  /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|^[^\S\n]*(#)(?!>).*$/gm
// After a command, `#` needs a blank: `#word` is an argument in default zsh, and `|#` can be part of a pattern.
const HASH_COMMENT_START_RE = /#(?:(?<=^\s*#)(?!>)|(?<=(?<!\\)(?:\\\\)*[ \t;&]#)(?=[ \t#]|$))/y
const ENDS_WITH_ESCAPE_RE = /(?<!\\)(?:\\\\)*\\$/
const LINE_CONTINUATION_RE = /(?<!\\)((?:\\\\)*)\\\n/g
const THEN_KEYWORD_RE = /(?:^|[;&|(])[^\S\n]*then\b/m
// Shell grammar rejects `;` after an unescaped operator, or after a word that opens a block.
const ENDS_WITH_OPERATOR_RE = /(?<!\\)(?:\\\\)*[|&;]$/
const ENDS_WITH_BLOCK_OPENER_RE =
  /(?:^|(?<!\\)(?:\\\\)*[;&|(])\s*(?:then|do|[{(])$|\)\s*[{(]$|\$\($/
const ENDS_WITH_ELSE_RE = /(?:^|(?<!\\)(?:\\\\)*[;&|(])\s*else$/
const FISH_END_RE = /(?:^|[;&|(])[^\S\n]*end(?=[\s;&|)]|$)/m
const ESAC_RE = /(?:^|[;&|()])[^\S\n]*esac(?=[\s;&|)`]|$)/m
const CASE_OR_ESAC_RE =
  /(?:^|[;&|(){`])\s*(?:(?:then|do|else|if|elif|while|until|time|!)\s+)*(case(?=\s)|esac(?=[\s;&|)`]|$))/g
const OPENS_CASE_RE = /(?:^|[;&|({])\s*(?:(?:then|do|else)\s+)?case\s(?:(?!\sin\s).)*\sin$/
const ENDS_CASE_BRANCH_RE = /(?<!\\)(?:\\\\)*;(?:;&?|&)$/
const CASE_PATTERN_RE = /^(?!esac\b)\(?[^()]*\)$/
// zsh runs `function f` and a `(` below it as two commands. PowerShell's `[Console]::Clear()` is a call, not a header.
const FUNCTION_BODY_ON_NEXT_LINE_RE =
  /^(?:function\s+[^\s()]+\n\{|(?:function\s+)?[^\s()'"$=[{]+\s*\(\)\n[{(])/
// As an argument, `x=(` is text and a command substitution in fish, PowerShell or cmd.
const BEFORE_ARRAY_RE =
  /(?:^|[;&|(){])\s*(?:(?:then|do|else)\s+)?(?:(?:declare|typeset|local|readonly)\s(?:[^;&|()]*\s)?)?[A-Za-z_]\w*\+?=(?=\()/g
const QUOTED_TEXT_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g

const QUOTES = new Set<string | undefined>(['"', "'", "$'"])

/**
 * The innermost quote, array, `case` or bracket still open at the end of each line.
 * With `commentStarts`, also records where each line's `#` comment starts and skips the comment.
 */
function findOpenSyntax(lines: string[], commentStarts?: number[]): (string | undefined)[] {
  // Innermost last, so commands in an array element's `$(...)` still get their `;`.
  const open: string[] = []
  let recordedStarts = commentStarts
  return lines.map((line, lineIndex) => {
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
      } else if (char === '"' || char === '`') {
        if (inside === char) {
          open.pop()
        } else {
          open.push(char)
        }
      } else if (char === '$' && (line[index + 1] === '(' || line[index + 1] === '{')) {
        index += 1
        open.push(line[index])
      } else if (inside === '"') {
        continue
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
        open.push('case')
      } else if (caseWords.get(index) === 'esac' && inside === 'case') {
        open.pop()
      } else if (char === '(') {
        open.push(arrayStarts.has(index) ? 'array' : '(')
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

function stripHashComments(lines: string[]): string[] {
  const commentStarts: number[] = []
  findOpenSyntax(lines, commentStarts)
  return lines.map((line, index) => line.slice(0, commentStarts[index]))
}

/** Trims a line but keeps a blank escaped at its end, or the backslash would escape the joining `;`. */
function trimPosixLine(line: string): string {
  const trimmed = line.trim()
  return ENDS_WITH_ESCAPE_RE.test(trimmed) ? line.trimStart().slice(0, trimmed.length + 1) : trimmed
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

/** One line that runs the same commands as the saved ones. */
export function joinShellLines(
  rawLines: string[],
  hostPlatform: NodeJS.Platform | undefined
): string {
  // On Windows a trailing backslash ends a path such as `cd C:\`, and cmd has no `#` comments.
  const isPosixHost = hostPlatform !== undefined && hostPlatform !== 'win32'
  const script = (isPosixHost ? stripHashComments(rawLines) : rawLines)
    .join('\n')
    .replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, (match, comment?: string) => (comment ? '' : match))
  const lines = (isPosixHost ? script.replace(LINE_CONTINUATION_RE, '$1') : script)
    .split('\n')
    .map((line) => (isPosixHost ? trimPosixLine(line) : line.trim()))
    .filter((line) => line.length > 0)
  const unquotedScript = script.replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, '')
  // Fish has no `then`, and reads `else if` as one branch where `else; if` nests.
  const hasThen = THEN_KEYWORD_RE.test(unquotedScript)
  // In fish, `case x in` and `function f` are complete commands.
  const isFish = FISH_END_RE.test(unquotedScript) && !ESAC_RE.test(unquotedScript)
  const opensCase = lines.map((line) => OPENS_CASE_RE.test(line))
  const openSyntax = findOpenSyntax(lines)
  const casePatternLines = findCasePatternLines(lines, opensCase)
  return lines
    .map((line, index) => {
      if (index === lines.length - 1) {
        return line
      }
      const rejectsSemicolon =
        ENDS_WITH_OPERATOR_RE.test(line) ||
        ENDS_WITH_BLOCK_OPENER_RE.test(line) ||
        (hasThen && ENDS_WITH_ELSE_RE.test(line)) ||
        openSyntax[index] === 'array' ||
        (!isFish &&
          !QUOTES.has(openSyntax[index]) &&
          (opensCase[index] ||
            casePatternLines[index] ||
            FUNCTION_BODY_ON_NEXT_LINE_RE.test(`${line}\n${lines[index + 1]}`)))
      return `${line}${rejectsSemicolon ? ' ' : '; '}`
    })
    .join('')
}
