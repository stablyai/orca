import type { ParsedTerminalFileLink } from './terminal-links'

const SUMMARY_PREFIXES = [' rename ', ' copy ']
const SUMMARY_SIMILARITY = / \(\d+%\)$/
const STAT_SUFFIX = /^ \| +(?:\d+(?: [+-]*)?|Bin(?: .*)?)$/
// Why spaces: git separates `--numstat` fields with tabs, but a terminal only moves the cursor, so its rows hold blanks.
export const GIT_NUMSTAT_PREFIX = /^((?:-|\d+)[\t ]+)(?:-|\d+)[\t ]+/
const SUMMARY_MODE_PREFIX = /^ (?:(?:create|delete) mode \d{6}|mode change \d{6} => \d{6}) /

// Why: git prints a stat or summary path field as `prefix{old => new}suffix` when both paths share
// directories (diff.c pprint_rename); the field may contain spaces, so read it by the line's shape.
function readGitPathField(lineText: string): { start: number; field: string } | null {
  // Only --numstat puts the path last, with no alignment padding after it.
  const numstat = GIT_NUMSTAT_PREFIX.exec(lineText)
  if (numstat) {
    const start = numstat[0].length
    return start < lineText.length ? { start, field: lineText.slice(start) } : null
  }
  const line = lineText.trimEnd()
  const summaryPrefix = SUMMARY_PREFIXES.find((prefix) => line.startsWith(prefix))
  if (summaryPrefix) {
    const similarity = SUMMARY_SIMILARITY.exec(line)
    return similarity
      ? { start: summaryPrefix.length, field: line.slice(summaryPrefix.length, similarity.index) }
      : null
  }
  const fieldPrefix = SUMMARY_MODE_PREFIX.exec(line)?.[0]
  if (fieldPrefix) {
    return { start: fieldPrefix.length, field: line.slice(fieldPrefix.length) }
  }
  // Why: the path itself may contain ` | `; the stat counts after the last one never do.
  const bar = line.lastIndexOf(' | ')
  return line.startsWith(' ') && bar > 1 && STAT_SUFFIX.test(line.slice(bar))
    ? { start: 1, field: line.slice(1, bar).trimEnd() }
    : null
}

// Why: git opens the brace at a directory boundary and closes it before one, so braces that are
// part of a directory or file name sit elsewhere.
function closesBeforeBoundary(field: string, close: number): boolean {
  return close + 1 === field.length || field[close + 1] === '/'
}

function renameBraces(field: string): { open: number; arrow: number; close: number } | null {
  const unclosed: number[] = []
  const closeByOpen = new Map<number, number>()
  const closes: number[] = []
  const unopenedCloses: number[] = []
  const arrows: { open: number; arrow: number; nested: boolean }[] = []
  let open = -1
  for (let index = 0; index < field.length; index += 1) {
    if (field[index] === '{') {
      unclosed.push(index)
      open = index === 0 || field[index - 1] === '/' ? index : open
    } else if (field[index] === '}') {
      closes.push(index)
      const opened = unclosed.pop()
      if (opened === undefined) {
        unopenedCloses.push(index)
      } else {
        closeByOpen.set(opened, index)
      }
    } else if (open !== -1 && field.startsWith(' => ', index)) {
      arrows.push({ open, arrow: index, nested: unclosed.at(-1) !== open })
    }
  }

  let found: { open: number; arrow: number; close: number } | null = null
  for (const { open, arrow, nested } of arrows) {
    let close = closeByOpen.get(open) ?? -1
    const paired = close !== -1 && closesBeforeBoundary(field, close)
    if (paired && (close < arrow || nested)) {
      continue
    }
    if (!paired) {
      // Why: a lone brace in a name leaves no usable pair, so take the first close at a boundary.
      // If the old name's own `}` took the opening brace, git's close is one left without a partner.
      const candidates = close !== -1 && close < arrow ? unopenedCloses : closes
      close = candidates.find((index) => index > arrow && closesBeforeBoundary(field, index)) ?? -1
      if (close === -1) {
        return found
      }
    }
    // Why: a name can hold ` => ` too; with two possible separators the new path is unknown.
    if (found) {
      return null
    }
    found = { open, arrow, close }
  }
  return found
}

// Why: `cksum`, `sum` and `wc` also print two numbers and a name, but only git's tabs put both next fields on tab stops.
function isUntabbedNumstatRow(lineText: string): boolean {
  const match = GIT_NUMSTAT_PREFIX.exec(lineText)
  return (
    match !== null &&
    !match[0].includes('\t') &&
    (match[1].length % 8 !== 0 || match[0].length % 8 !== 0)
  )
}

// Git prints a directory named "~" literally, even when the shell would expand it.
export function gitPathText(path: string): string {
  return /^~[\\/]/.test(path) ? `./${path}` : path
}

/** Whether git printed the names on this line from the repo root (`--stat`, `--numstat` or a summary). */
export function isGitPathRow(lineText: string): boolean {
  return !isUntabbedNumstatRow(lineText) && readGitPathField(lineText) !== null
}

/** A complete path printed by Git, including the destination of an unshortened rename. */
export function detectGitSinglePathLinks(lineText: string): ParsedTerminalFileLink[] {
  if (isUntabbedNumstatRow(lineText)) {
    return []
  }
  const pathField = readGitPathField(lineText)
  if (!pathField || pathField.field.startsWith('.../')) {
    return []
  }
  const { start, field } = pathField
  const link = (offset: number): ParsedTerminalFileLink => {
    const pathText = field.slice(offset)
    return {
      pathText: gitPathText(pathText),
      line: null,
      column: null,
      startIndex: start + offset,
      endIndex: start + field.length,
      displayText: pathText
    }
  }
  const arrow = field.indexOf(' => ')
  if (arrow === -1) {
    return [link(0)]
  }
  if (
    arrow === 0 ||
    arrow + 4 === field.length ||
    SUMMARY_MODE_PREFIX.test(lineText) ||
    /[{}"]/.test(field) ||
    arrow !== field.lastIndexOf(' => ')
  ) {
    return []
  }
  const destination = link(arrow + 4)
  // A stat row can name a literal file containing " => ". The longest existing path wins.
  return SUMMARY_PREFIXES.some((prefix) => lineText.startsWith(prefix))
    ? [destination]
    : [link(0), destination]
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
      pathText: gitPathText(pathText),
      line: null,
      column: null,
      startIndex: start,
      endIndex: start + field.length,
      displayText: field
    }
  ]
}
