// Matches quoted text first, so that a `#` line inside a string is kept; `#>` closes a PowerShell comment.
const QUOTED_TEXT_OR_COMMENT_LINE_RE =
  /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|^[^\S\n]*(#)(?!>).*$/gm
const LINE_CONTINUATION_RE = /(?<!\\)((?:\\\\)*)\\\n/g
const THEN_KEYWORD_RE = /(?:^|[;&|(])[^\S\n]*then\b/m
// Shell grammar rejects `;` after an unescaped operator, or after a word that opens a block.
const ENDS_WITH_OPERATOR_RE = /(?<!\\)(?:\\\\)*[|&;]$/
const ENDS_WITH_BLOCK_OPENER_RE = /(?:^|[;&|(])\s*(?:then|do|[{(])$|\)\s*[{(]$|\$\($/
const ENDS_WITH_ELSE_RE = /(?:^|[;&|(])\s*else$/
const OPENS_CASE_RE = /(?:^|[;&|({])\s*(?:(?:then|do|else)\s+)?case\s.*\sin$/
const ENDS_CASE_BRANCH_RE = /(?<!\\)(?:\\\\)*;(?:;&?|&)$/
const CASE_PATTERN_RE = /^\(?[^()]*\)$/
const FUNCTION_HEADER_RE = /^(?:function\s+[^\s()]+(?:\s*\(\))?|[^\s()'"$]+\s*\(\))$/
const ENDS_WITH_ASSIGNMENT_RE = /(?:^|[\s;&|(])[A-Za-z_]\w*\+?=$/
const QUOTED_TEXT_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g

/** Whether each line ends inside a multi-line array, where the shell takes words and no `;`. */
function findArrayLines(lines: string[]): boolean[] {
  // Innermost last, so commands in an array element's `$(...)` still get their `;`.
  const open: ('array' | 'parens' | 'braces' | 'single' | 'double')[] = []
  return lines.map((line) => {
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index]
      const inside = open.at(-1)
      if (inside === 'single') {
        if (char === "'") {
          open.pop()
        }
      } else if (char === '\\') {
        index += 1
      } else if (char === '"') {
        if (inside === 'double') {
          open.pop()
        } else {
          open.push('double')
        }
      } else if (char === '$' && (line[index + 1] === '(' || line[index + 1] === '{')) {
        index += 1
        open.push(line[index] === '(' ? 'parens' : 'braces')
      } else if (inside === 'double') {
        continue
      } else if (char === "'") {
        open.push('single')
      } else if (inside === 'braces') {
        if (char === '}') {
          open.pop()
        }
      } else if (char === '(') {
        open.push(ENDS_WITH_ASSIGNMENT_RE.test(line.slice(0, index)) ? 'array' : 'parens')
      } else if (char === ')') {
        open.pop()
      }
    }
    return open.at(-1) === 'array'
  })
}

/** Whether each line is only a `case` pattern, such as `a|b)`. */
function findCasePatternLines(lines: string[]): boolean[] {
  let expectsPattern = false
  return lines.map((line) => {
    const isPattern = expectsPattern && CASE_PATTERN_RE.test(line.replace(QUOTED_TEXT_RE, 'x'))
    expectsPattern = OPENS_CASE_RE.test(line) || ENDS_CASE_BRANCH_RE.test(line)
    return isPattern
  })
}

/** One line that runs the same commands as the saved ones. */
export function joinShellLines(
  rawLines: string[],
  hostPlatform: NodeJS.Platform | undefined
): string {
  const script = rawLines
    .join('\n')
    .replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, (match, comment?: string) => (comment ? '' : match))
  // On Windows a trailing backslash ends a path such as `cd C:\`.
  const isPosixHost = hostPlatform !== undefined && hostPlatform !== 'win32'
  const lines = (isPosixHost ? script.replace(LINE_CONTINUATION_RE, '$1') : script)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  // Fish has no `then`, and reads `else if` as one branch where `else; if` nests.
  const hasThen = THEN_KEYWORD_RE.test(script.replace(QUOTED_TEXT_OR_COMMENT_LINE_RE, ''))
  const arrayLines = findArrayLines(lines)
  const casePatternLines = findCasePatternLines(lines)
  return lines
    .map((line, index) => {
      if (index === lines.length - 1) {
        return line
      }
      const rejectsSemicolon =
        ENDS_WITH_OPERATOR_RE.test(line) ||
        ENDS_WITH_BLOCK_OPENER_RE.test(line) ||
        (hasThen && ENDS_WITH_ELSE_RE.test(line)) ||
        OPENS_CASE_RE.test(line) ||
        casePatternLines[index] ||
        arrayLines[index] ||
        (FUNCTION_HEADER_RE.test(line) && /^[{(]/.test(lines[index + 1]))
      return `${line}${rejectsSemicolon ? ' ' : '; '}`
    })
    .join('')
}
