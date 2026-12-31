const CMD_COMMENT_LINE_RE = /^[^\S\n]*(?:#|::|(?:@[^\S\n]*)?rem(?=$|[\s;,=()&|<>])).*$/i
// Comment lines, caret escapes, and quoted runs match first: only a bare `^` continues a cmd line.
const CMD_TEXT_OR_CONTINUATION_RE =
  /(^[^\S\n]*(?:#|::|(?:@[^\S\n]*)?rem(?=$|[\s;,=()&|<>])).*$|\^.|"[^"\n]*(?:"|$))|\^\n(?![^\S\n]*(?:#|$))([^\S\n]*)/gim

type CmdScanState = { inQuotes: boolean; escaped: boolean; last: string }
type CmdStatement = { lines: string[]; unbalanced: boolean }

/** Walks a cmd.exe line outside `"..."` and `^.` escapes. */
function scanCmd(
  line: string,
  visit?: (char: string, index: number) => boolean | void
): CmdScanState {
  let inQuotes = false
  let escaped = false
  let last = ''
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (inQuotes) {
      if (char === '"') {
        inQuotes = false
      }
      continue
    }
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '^') {
      escaped = true
      continue
    }
    if (char === '"') {
      inQuotes = true
      continue
    }
    last = char
    if (visit?.(char, index) === false) {
      break
    }
  }
  return { inQuotes, escaped, last }
}

function trimCmdLine(line: string): string {
  const trimmed = line.trim()
  const normalized = trimmed.replace(/\)\s+(?=\))/g, ')')
  return normalized && scanCmd(normalized).escaped
    ? line.trimStart().slice(0, normalized.length + 1)
    : normalized
}

function countCmdParentheses(line: string): number {
  let balance = 0
  scanCmd(line, (char) => {
    if (char === '(') {
      balance += 1
    } else if (char === ')') {
      balance -= 1
    }
  })
  return balance
}

function containsCmdCompound(line: string): boolean {
  let unquoted = ''
  scanCmd(line, (char) => {
    unquoted += char
  })
  return /(?:^|[;&|()])\s*(?:@[\t ]*)?(?:if|for)(?=\s|\/|$)/i.test(unquoted)
}

function endsWithCmdOperator(line: string): boolean {
  const end = scanCmd(line)
  return !end.inQuotes && !end.escaped && (end.last === '&' || end.last === '|')
}

function cmdLineSeparator(line: string): string {
  const end = scanCmd(line)
  if (end.escaped) {
    return ' & '
  }
  return endsWithCmdOperator(line) ? ' ' : '& '
}

function endsWithCmdOpenParen(line: string): boolean {
  const end = scanCmd(line)
  return !end.inQuotes && !end.escaped && end.last === '('
}

function startsWithCmdCloseParen(line: string): boolean {
  return line.trimStart().startsWith(')')
}

function startsWithCmdElse(line: string): boolean {
  return /^(?:\)\s*)?else(?:\s|$)/i.test(line.trim())
}

function joinCmdStatement(lines: string[]): string {
  return lines
    .map((line, index) => {
      if (index === lines.length - 1) {
        return line
      }
      const next = lines[index + 1]
      if (endsWithCmdOpenParen(line) || startsWithCmdCloseParen(next)) {
        return line
      }
      if (startsWithCmdElse(next)) {
        return `${line} `
      }
      return `${line}${cmdLineSeparator(line)}`
    })
    .join('')
}

function collectCmdStatements(lines: string[]): CmdStatement[] {
  const statements: CmdStatement[] = []
  let current: string[] = []
  let balance = 0
  let unbalanced = false

  for (const line of lines) {
    if (current.length && balance === 0 && !startsWithCmdElse(line)) {
      statements.push({ lines: current, unbalanced })
      current = []
      unbalanced = false
    }
    current.push(line)
    balance += countCmdParentheses(line)
    if (balance < 0) {
      balance = 0
      unbalanced = true
    }
  }
  if (current.length) {
    statements.push({ lines: current, unbalanced })
  }
  return statements
}

/** Joins a multiline script into one command line valid for Windows cmd.exe (`&` separator, not `;`). */
export function joinCmdLines(rawLines: string[]): string {
  const lines = rawLines
    .join('\n')
    .replace(CMD_TEXT_OR_CONTINUATION_RE, (_, text: string | undefined, gap: string | undefined) =>
      text !== undefined ? text : gap ? ' ' : ''
    )
    .split('\n')
    .map(trimCmdLine)
    .filter((line) => line && !CMD_COMMENT_LINE_RE.test(line))
  if (lines.length <= 1) {
    return lines[0] ?? ''
  }

  const statements = collectCmdStatements(lines).map(({ lines: statementLines, unbalanced }) => {
    const statement = joinCmdStatement(statementLines)
    return {
      rendered: !unbalanced && containsCmdCompound(statement) ? `(${statement})` : statement,
      lastLine: statementLines.at(-1) ?? ''
    }
  })
  return statements
    .map(({ rendered, lastLine }, index) => {
      if (index === statements.length - 1) {
        return rendered
      }
      return `${rendered}${cmdLineSeparator(lastLine)}`
    })
    .join('')
}
