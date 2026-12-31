const CMD_REM_RE = /^(?:@[^\S\n]*)?rem(?=$|[\s;,=()&|<>])/i
const CMD_COMMENT_LINE_RE = /^[^\S\n]*(?:#|::|(?:@[^\S\n]*)?rem(?=$|[\s;,=()&|<>])).*$/i
// Comment lines, caret escapes, and quoted runs match first: only a bare `^` continues a cmd line.
const CMD_TEXT_OR_CONTINUATION_RE =
  /(^[^\S\n]*(?:#|::|(?:@[^\S\n]*)?rem(?=$|[\s;,=()&|<>])).*$|\^.|"[^"\n]*(?:"|$))|\^\n(?![^\S\n]*(?:#|$))([^\S\n]*)/gim
const CMD_IF_HEADER_RE =
  /^(?:@[^\S\n]*)?if(?:\s+\/i)?(?:\s+not)?\s+(?:(?:exist|defined|errorlevel|cmdextversion)\s+(?:"[^"]*"|[^\s"])+|(?:"[^"]*"|[^\s"=])+(?:\s*==\s*|\s+(?:equ|neq|lss|leq|gtr|geq)\s+)(?:"[^"]*"|[^\s"])+)$/i
const CMD_ELSE_PREFIX_RE = /^(?:\)\s*)?else(?:\s+|$)/i
const CMD_FOR_DO_HEADER_RE = /^(?:@[^\S\n]*)?for\s+[\s\S]*\)\s*do$/i
const CMD_FOR_IN_HEADER_RE =
  /^(?:@[^\S\n]*)?for\s+(?:(?:(?!\)\s*do\b)[\s\S])*\s)?%%?[A-Za-z]\s+in$/i
const CMD_COMPOUND_START_RE = /^(?:@[^\S\n]*)?(?:if|for)(?=[\s(])/i
const CMD_IF_START_RE = /^(?:@[^\S\n]*)?if(?:\s+\/i)?(?:\s+not)?\s/i
const CMD_ELSE_START_RE = /^else(?=$|[\s(])/i

type CmdScanState = { inQuotes: boolean; escaped: boolean; last: string }
type CmdFrame = { statements: string[]; current: string }

/** Walks a cmd.exe line outside `"..."` and `^.` escapes; returning `false` stops early. */
function scanCmd(
  line: string,
  visit?: (char: string, index: number) => boolean | void
): CmdScanState {
  let inQuotes = false
  let escaped = false
  let last = ''
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (inQuotes || escaped || char === '^' || char === '"') {
      inQuotes = inQuotes ? char !== '"' : !escaped && char === '"'
      escaped = !inQuotes && !escaped && char === '^'
      last = ''
    } else {
      last = char
      if (visit?.(char, index) === false) {
        break
      }
    }
  }
  return { inQuotes, escaped, last }
}

function trimCmdLine(line: string): string {
  const trimmed = line.trim()
  return trimmed && scanCmd(trimmed).escaped
    ? line.trimStart().slice(0, trimmed.length + 1)
    : trimmed
}

/** Active cmd.exe command clause before `endIndex` at the current parenthesis depth. */
function currentCmdClauseBefore(line: string, endIndex: number): string {
  const text = line.slice(0, endIndex)
  const stack: [number, number][] = [[0, -1]]
  scanCmd(text, (char, index) => {
    const top = stack.at(-1)
    if (!top) {
      return
    }
    if (char === '&' || char === '|') {
      top[0] = index + 1
      top[1] = -1
    } else if (char === '(') {
      stack.push([index + 1, -1])
    } else if (char === ')' && stack.length > 1) {
      stack.pop()
      const parent = stack.at(-1)
      if (parent) {
        parent[1] = index
      }
    }
  })
  const [baseStart, lastClose] = stack.at(-1) ?? [0, -1]
  if (lastClose >= baseStart) {
    const before = text.slice(baseStart, lastClose + 1).trimStart()
    const after = text.slice(lastClose).trim()
    if (
      (before.startsWith(')') || CMD_IF_START_RE.test(before)) &&
      CMD_ELSE_PREFIX_RE.test(after)
    ) {
      return after
    }
  }
  return text.slice(baseStart)
}

function isCmdClauseHeader(clause: string, allowForIn: boolean): boolean {
  const trimmed = clause.trim()
  if (!trimmed) {
    return true
  }
  if (CMD_ELSE_PREFIX_RE.test(trimmed)) {
    const rest = trimmed.replace(CMD_ELSE_PREFIX_RE, '').trim()
    return !rest || CMD_IF_HEADER_RE.test(rest)
  }
  return (
    CMD_IF_HEADER_RE.test(trimmed) ||
    CMD_FOR_DO_HEADER_RE.test(trimmed) ||
    (allowForIn && CMD_FOR_IN_HEADER_RE.test(trimmed))
  )
}

function opensCmdGroup(line: string, index: number, allowForIn: boolean): boolean {
  const prev = line[index - 1]
  return (
    (prev === undefined || /[\s"&|()]/.test(prev)) &&
    isCmdClauseHeader(currentCmdClauseBefore(line, index), allowForIn)
  )
}

/** Strips or replaces top-level cmd.exe comments (`#`, `::`, `rem`) that would swallow later joined commands. */
function stripCmdLineComment(rawLine: string): string {
  if (CMD_COMMENT_LINE_RE.test(rawLine)) {
    return ''
  }
  let depth = 0
  let rewritten: string | null = null
  scanCmd(rawLine, (char, index) => {
    if (char === '(' && opensCmdGroup(rawLine, index, true)) {
      depth += 1
      return undefined
    }
    if (char === ')' && depth > 0) {
      depth -= 1
      return undefined
    }
    if (depth > 0) {
      return undefined
    }
    const isAmp = char === '&' && rawLine[index - 1] !== '>' && rawLine[index - 1] !== '<'
    const isOr = char === '|' && rawLine[index + 1] === '|'
    if (isAmp || isOr) {
      const after = rawLine
        .slice(isOr || rawLine[index + 1] === '&' ? index + 2 : index + 1)
        .trimStart()
      if (after.startsWith('::') || CMD_REM_RE.test(after)) {
        rewritten = trimCmdLine(
          isOr ? `${rawLine.slice(0, index + 2)} (call )` : rawLine.slice(0, index)
        )
        return false
      }
    } else if (
      (char === ' ' || char === '\t') &&
      CMD_REM_RE.test(rawLine.slice(index + 1).trimStart())
    ) {
      const clause = currentCmdClauseBefore(rawLine, index).trim()
      if (clause && isCmdClauseHeader(clause, false)) {
        rewritten = trimCmdLine(`${rawLine.slice(0, index)} (call )`)
        return false
      }
    }
    return undefined
  })
  return rewritten ?? trimCmdLine(rawLine)
}

function canWrapCmdCompound(statement: string): boolean {
  let hasCompound = CMD_COMPOUND_START_RE.test(statement)
  let depth = 0
  const end = scanCmd(statement, (char, index) => {
    if (char === '(' && opensCmdGroup(statement, index, true)) {
      depth += 1
    } else if (char === ')') {
      depth -= 1
      if (depth < 0) {
        return false
      }
    } else if (
      depth === 0 &&
      !hasCompound &&
      (char === '&' || char === '|') &&
      statement[index - 1] !== '>' &&
      statement[index - 1] !== '<' &&
      CMD_COMPOUND_START_RE.test(statement.slice(index + 1).trimStart())
    ) {
      hasCompound = true
    }
    return undefined
  })
  return hasCompound && !end.inQuotes && !end.escaped && depth === 0
}

function joinCmdStatements(statements: string[]): string {
  return statements
    .map((statement, index) => {
      if (index === statements.length - 1) {
        return statement
      }
      const rendered = canWrapCmdCompound(statement) ? `(${statement})` : statement
      return `${rendered}${scanCmd(rendered).escaped ? ' & ' : '& '}`
    })
    .join('')
}

function popCmdFrame(frames: CmdFrame[], closeParen: boolean): boolean {
  const child = frames.pop()
  const parent = frames.at(-1)
  if (!child || !parent) {
    return false
  }
  const body =
    joinCmdStatements(child.current ? [...child.statements, child.current] : child.statements) ||
    (closeParen ? 'call ' : '')
  parent.current += closeParen ? `${body}${scanCmd(body).escaped ? ' ' : ''})` : body
  return true
}

/** Joins a multiline script into one command line valid for Windows cmd.exe (`&` separator, not `;`). */
export function joinCmdLines(rawLines: string[]): string {
  const lines = rawLines
    .join('\n')
    .replace(CMD_TEXT_OR_CONTINUATION_RE, (_, text: string | undefined, gap: string | undefined) =>
      text !== undefined ? text : gap ? ' ' : ''
    )
    .split('\n')
    .map(stripCmdLineComment)
    .filter(Boolean)
  if (lines.length <= 1) {
    return lines[0] ?? ''
  }

  const frames: CmdFrame[] = [{ statements: [], current: '' }]
  let prevContinues = false
  let prevEndedWithCloseParen = false
  for (const rawLine of lines) {
    let line = rawLine
    let closed = false
    while (line.startsWith(')') && frames.length > 1 && popCmdFrame(frames, true)) {
      line = line.slice(1).trimStart()
      closed = true
    }
    const rest = closed ? trimCmdLine(line) : line
    const frame = frames.at(-1)
    if (!frame) {
      break
    }
    if (
      closed ||
      !frame.current ||
      prevContinues ||
      (prevEndedWithCloseParen && CMD_ELSE_START_RE.test(rest))
    ) {
      frame.current = rest ? (frame.current ? `${frame.current} ${rest}` : rest) : frame.current
    } else {
      frame.statements.push(frame.current)
      frame.current = rest
    }
    const end = scanCmd(frame.current)
    if (
      end.last === '(' &&
      isCmdClauseHeader(currentCmdClauseBefore(frame.current, frame.current.length - 1), false)
    ) {
      frames.push({ statements: [], current: '' })
      prevContinues = false
      prevEndedWithCloseParen = false
    } else {
      const clause = currentCmdClauseBefore(frame.current, frame.current.length).trim()
      const endsElse =
        CMD_ELSE_PREFIX_RE.test(clause) && !clause.replace(CMD_ELSE_PREFIX_RE, '').trim()
      prevContinues =
        end.last === '&' ||
        end.last === '|' ||
        (!end.inQuotes && !end.escaped && (endsElse || CMD_FOR_DO_HEADER_RE.test(clause)))
      prevEndedWithCloseParen = end.last === ')'
    }
  }
  while (frames.length > 1 && popCmdFrame(frames, false)) {
    // Collapse any unclosed blocks without inventing a closing `)`.
  }
  return joinCmdStatements(
    frames[0].current ? [...frames[0].statements, frames[0].current] : frames[0].statements
  )
}
