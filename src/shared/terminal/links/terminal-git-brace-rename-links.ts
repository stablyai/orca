import type { ParsedTerminalFileLink } from './terminal-links'

const SUMMARY_PREFIXES = [' rename ', ' copy ']
const SUMMARY_SIMILARITY = / \(\d+%\)$/
const STAT_SUFFIX = /^ \| +(?:\d+(?: [+-]*)?|Bin(?: .*)?)$/
// Why spaces: git separates `--numstat` fields with tabs, but a terminal only moves the cursor, so its rows hold blanks.
const NUMSTAT_PREFIX = /^(?:-|\d+)[\t ]+(?:-|\d+)[\t ]+/

// Why: git prints a stat or summary path field as `prefix{old => new}suffix` when both paths share
// directories (diff.c pprint_rename); the field may contain spaces, so read it by the line's shape.
function readGitPathField(lineText: string): { start: number; field: string } | null {
  const line = lineText.trimEnd()
  const summaryPrefix = SUMMARY_PREFIXES.find((prefix) => line.startsWith(prefix))
  if (summaryPrefix) {
    const similarity = SUMMARY_SIMILARITY.exec(line)
    return similarity
      ? { start: summaryPrefix.length, field: line.slice(summaryPrefix.length, similarity.index) }
      : null
  }
  const numstatPrefix = NUMSTAT_PREFIX.exec(line)?.[0]
  if (numstatPrefix) {
    return { start: numstatPrefix.length, field: line.slice(numstatPrefix.length) }
  }
  // Why: the path itself may contain ` | `; the stat counts after the last one never do.
  const bar = line.lastIndexOf(' | ')
  return line.startsWith(' ') && bar > 1 && STAT_SUFFIX.test(line.slice(bar))
    ? { start: 1, field: line.slice(1, bar).trimEnd() }
    : null
}

function matchingBrace(field: string, open: number): number {
  let depth = 0
  for (let index = open; index < field.length; index += 1) {
    if (field[index] === '{') {
      depth += 1
    } else if (field[index] === '}') {
      depth -= 1
      if (depth === 0) {
        return index
      }
    }
  }
  return -1
}

// Why: git opens the brace at a directory boundary and closes it before one, so braces that are
// part of a directory or file name sit elsewhere. The separator arrow is the one inside the outer
// pair whose matching brace is the closing brace; an inner ` => ` or a full `old => new` rename's
// literal braces must not be mistaken for it.
function renameBraces(field: string): { open: number; arrow: number; close: number } | null {
  let found: { open: number; arrow: number; close: number } | null = null
  for (let arrow = field.indexOf(' => '); arrow !== -1; arrow = field.indexOf(' => ', arrow + 4)) {
    let open = field.lastIndexOf('{', arrow)
    while (open > 0 && field[open - 1] !== '/') {
      open = field.lastIndexOf('{', open - 1)
    }
    let close = field.indexOf('}', arrow + 4)
    while (close !== -1 && close + 1 < field.length && field[close + 1] !== '/') {
      close = field.indexOf('}', close + 1)
    }
    if (open === -1 || close === -1 || matchingBrace(field, open) !== close) {
      continue
    }
    if (found !== null) {
      return null
    }
    found = { open, arrow, close }
  }
  return found
}

/** The renamed path on a git `--stat`, `--numstat` or summary line written as `prefix{old => new}suffix`, read from the repo root. */
export function detectGitBraceRenameLinks(lineText: string): ParsedTerminalFileLink[] {
  if (!lineText.includes(' => ')) {
    return []
  }
  const pathField = readGitPathField(lineText)
  if (!pathField) {
    return []
  }
  const { start, field } = pathField
  const braces = renameBraces(field)
  if (!braces) {
    return []
  }
  const { open, arrow, close } = braces
  const prefix = field.slice(0, open)
  const suffix = field.slice(close + 1)
  // Why: a shortened stat path (`.../{a => b}/x`) is incomplete.
  if (prefix.startsWith('.../')) {
    return []
  }
  // Why: an empty side (`src/{sub => }/a.ts`) leaves a doubled or leading separator.
  const pathText = `${prefix}${field.slice(arrow + 4, close)}${suffix}`
    .replace(/\/{2,}/g, '/')
    .replace(/^\//, '')
  if (pathText === '' || pathText.endsWith('/')) {
    return []
  }
  return [
    {
      pathText,
      line: null,
      column: null,
      startIndex: start,
      endIndex: start + field.length,
      displayText: field
    }
  ]
}
