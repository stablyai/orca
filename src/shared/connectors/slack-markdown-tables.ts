import { skipMarkdownBacktickRun } from '../markdown/markdown-code-span-scanner'
import { createMarkdownFenceTracker, forEachMarkdownLine } from '../markdown/markdown-fence-scanner'

type RawLine = { text: string; eol: string; inFence: boolean }

const BLANK_LINE = /^[ \t]*$/
const INDENTED_CODE = /^(?: {4}|\t)/
const BLOCK_PREFIX =
  /^ {0,3}(?:#{1,6}(?:\s|$)|>|(?:[*+-]|\d{1,9}[.)])[ \t]|(?:-[ \t]*){3,}$|(?:_[ \t]*){3,}$|(?:\*[ \t]*){3,}$)/
const LIST_DASH_START = /^ {0,3}-(?:\s|$)/
const DELIMITER_CELL = /^:?-+:?$/
const SLACK_TOKEN_PREFIX = /^(?:https?:\/\/|mailto:|[@#!])/i

function isEscapedAt(line: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && line.charCodeAt(i) === 92; i -= 1) {
    slashes += 1
  }
  return slashes % 2 === 1
}

function pairBacktickRuns(lens: readonly number[]): Int32Array {
  const nextSameLen = new Int32Array(lens.length)
  const laterByLen = new Map<number, number>()
  for (let r = lens.length - 1; r >= 0; r -= 1) {
    const len = lens[r]!
    nextSameLen[r] = laterByLen.get(len) ?? -1
    laterByLen.set(len, r)
  }
  return nextSameLen
}

function indexSameLineCodeSpans(line: string): Map<number, number> {
  const spans = new Map<number, number>()
  if (!line.includes('`')) {
    return spans
  }
  const starts: number[] = []
  const ends: number[] = []
  const lens: number[] = []
  for (let start = line.indexOf('`'); start !== -1; start = line.indexOf('`', start)) {
    const end = skipMarkdownBacktickRun(line, start)
    starts.push(start)
    ends.push(end)
    lens.push(end - start)
    start = end
  }
  const nextSameLen = pairBacktickRuns(lens)
  for (let r = 0; r < starts.length;) {
    const closer = nextSameLen[r]!
    if (closer === -1 || isEscapedAt(line, starts[r]!)) {
      r += 1
    } else {
      spans.set(starts[r]!, ends[closer]!)
      r = closer + 1
    }
  }
  return spans
}

function markMultilineCodeSpanLines(lines: readonly RawLine[]): Uint8Array {
  const covered = new Uint8Array(lines.length)
  for (let i = 0, paragraphStart = -1; i <= lines.length; i += 1) {
    const line = lines[i]
    const inParagraph = line !== undefined && !line.inFence && !BLANK_LINE.test(line.text)
    if (inParagraph && paragraphStart === -1) {
      paragraphStart = i
    } else if (!inParagraph && paragraphStart !== -1) {
      const runLines: number[] = []
      const runLens: number[] = []
      const runEscaped: boolean[] = []
      for (let lineIdx = paragraphStart; lineIdx < i; lineIdx += 1) {
        const text = lines[lineIdx]!.text
        for (let pos = text.indexOf('`'); pos !== -1; pos = text.indexOf('`', pos)) {
          const end = skipMarkdownBacktickRun(text, pos)
          runLines.push(lineIdx)
          runLens.push(end - pos)
          runEscaped.push(isEscapedAt(text, pos))
          pos = end
        }
      }
      const nextSameLen = runLines.length >= 2 ? pairBacktickRuns(runLens) : null
      for (let r = 0; nextSameLen !== null && r < runLines.length;) {
        const closer = nextSameLen[r]!
        if (closer === -1 || runEscaped[r]) {
          r += 1
        } else {
          if (runLines[r]! < runLines[closer]!) {
            covered.fill(1, runLines[r]!, runLines[closer]! + 1)
          }
          r = closer + 1
        }
      }
      paragraphStart = -1
    }
  }
  return covered
}

function slackAngleTokenEnd(line: string, start: number): number {
  if (!SLACK_TOKEN_PREFIX.test(line.slice(start + 1, start + 10))) {
    return -1
  }
  let pipe = -1
  for (let i = start + 1; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '<') {
      return -1
    }
    if (ch === '>') {
      return pipe > start + 1 && pipe < i - 1 ? i + 1 : -1
    }
    if (ch === '|' && pipe === -1) {
      pipe = i
    }
  }
  return -1
}

const unescapeTableCell = (cell: string): string =>
  cell.trim().replace(/\\([\\|])/g, (match, next: string) => (next === '|' ? '|' : match))

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (INDENTED_CODE.test(line) || !trimmed.includes('|')) {
    return null
  }
  const codeSpans = indexSameLineCodeSpans(trimmed)
  const hasLeadingPipe = trimmed.startsWith('|')
  const rawCells: string[] = []
  let cellStart = hasLeadingPipe ? 1 : 0
  let pipeCount = 0
  for (let i = cellStart; i < trimmed.length;) {
    const ch = trimmed[i]
    const tokenEnd = ch === '<' ? slackAngleTokenEnd(trimmed, i) : -1
    if (ch === '\\' && i + 1 < trimmed.length) {
      i += 2
    } else if (ch === '`') {
      i = codeSpans.get(i) ?? skipMarkdownBacktickRun(trimmed, i)
    } else if (tokenEnd !== -1) {
      i = tokenEnd
    } else if (ch === '|') {
      rawCells.push(trimmed.slice(cellStart, i))
      pipeCount += 1
      cellStart = ++i
    } else {
      i += 1
    }
  }
  if (pipeCount === 0 && !hasLeadingPipe) {
    return null
  }
  if (cellStart < trimmed.length) {
    rawCells.push(trimmed.slice(cellStart))
  }
  return rawCells.length > 0 ? rawCells.map(unescapeTableCell) : null
}

const isRowLineBlocked = (line: RawLine, covered: Uint8Array, index: number): boolean =>
  line.inFence ||
  covered[index] === 1 ||
  BLANK_LINE.test(line.text) ||
  INDENTED_CODE.test(line.text) ||
  BLOCK_PREFIX.test(line.text)

function parseTableHeader(
  lines: readonly RawLine[],
  covered: Uint8Array,
  index: number
): string[] | null {
  const header = lines[index]
  const delimiter = lines[index + 1]
  if (
    !header ||
    !delimiter ||
    isRowLineBlocked(header, covered, index) ||
    delimiter.inFence ||
    covered[index + 1] === 1 ||
    INDENTED_CODE.test(delimiter.text) ||
    LIST_DASH_START.test(delimiter.text)
  ) {
    return null
  }
  const headers = splitTableRow(header.text)
  const delimiters = splitTableRow(delimiter.text)
  return headers !== null &&
    delimiters !== null &&
    headers.length === delimiters.length &&
    delimiters.every((cell) => DELIMITER_CELL.test(cell))
    ? headers
    : null
}

function hasUnescapedStrongOutsideCode(value: string): boolean {
  const codeSpans = indexSameLineCodeSpans(value)
  for (let i = 0; i < value.length - 1;) {
    const ch = value[i]
    if (ch === '\\') {
      i += 2
    } else if (ch === '`') {
      i = codeSpans.get(i) ?? skipMarkdownBacktickRun(value, i)
    } else if ((ch === '*' && value[i + 1] === '*') || (ch === '_' && value[i + 1] === '_')) {
      return true
    } else {
      i += 1
    }
  }
  return false
}

const formatBoldLead = (value: string): string =>
  value.startsWith('*') || value.endsWith('*') || hasUnescapedStrongOutsideCode(value)
    ? value
    : `**${value}**`

const formatField = (header: string, value: string): string =>
  !header ? value : `${header}${header.endsWith(':') || header.endsWith('：') ? '' : ':'} ${value}`

function formatSlackTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  eol: string
): string | null {
  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), headers.length)
  if (headers.length === 1 && maxCols === 1) {
    const items = rows.map((row) => row[0] ?? '').filter(Boolean)
    return items.length === 0
      ? null
      : [
          ...(headers[0] ? [formatBoldLead(headers[0])] : []),
          ...items.map((item) => `- ${item}`)
        ].join(eol)
  }
  if (headers.length === 2 && maxCols <= 2) {
    const lines = rows.flatMap(([lead = '', value = '']) =>
      !lead && !value
        ? []
        : lead && value
          ? [`- ${formatBoldLead(lead)} — ${formatField(headers[1] ?? '', value)}`]
          : [lead ? `- ${formatBoldLead(lead)}` : `- ${formatField(headers[1] ?? '', value)}`]
    )
    return lines.length > 0 ? lines.join(eol) : null
  }
  const groups = rows.flatMap((row, rowIdx) => {
    const lead = row[0] ?? ''
    const fields = row
      .slice(1)
      .flatMap((value, offset) =>
        value ? [`- ${formatField(headers[offset + 1] ?? '', value)}`] : []
      )
    return !lead && fields.length === 0
      ? []
      : [[formatBoldLead(lead || `Row ${rowIdx + 1}`), ...fields].join(eol)]
  })
  return groups.length > 0 ? groups.join(`${eol}${eol}`) : null
}

/** Converts GFM pipe tables to Slack-friendly list blocks while leaving code blocks and spans intact. */
export function convertMarkdownTablesForSlack(text: string): string {
  if (!text || !text.includes('|') || !text.includes('-') || !/[\r\n]/.test(text)) {
    return text
  }
  const lines: RawLine[] = []
  const tracker = createMarkdownFenceTracker()
  forEachMarkdownLine(text, (lineStart, lineEnd, nextLineStart) => {
    const wasInside = tracker.insideFence
    const isFence = tracker.consumeRange(text, lineStart, lineEnd)
    lines.push({
      text: text.slice(lineStart, lineEnd),
      eol: text.slice(lineEnd, nextLineStart),
      inFence: wasInside || isFence
    })
  })
  const covered = markMultilineCodeSpanLines(lines)
  const parts: string[] = []
  let changed = false
  for (let i = 0; i < lines.length;) {
    const headers = parseTableHeader(lines, covered, i)
    if (headers !== null) {
      const bodyRows: string[][] = []
      let j = i + 2
      while (j < lines.length && !isRowLineBlocked(lines[j]!, covered, j)) {
        if (parseTableHeader(lines, covered, j) !== null) {
          break
        }
        const cells = splitTableRow(lines[j]!.text)
        if (cells === null) {
          break
        }
        bodyRows.push(cells)
        j += 1
      }
      const formatted =
        bodyRows.length > 0 ? formatSlackTable(headers, bodyRows, lines[i]!.eol || '\n') : null
      if (formatted !== null) {
        parts.push(formatted, lines[j - 1]!.eol)
        changed = true
        i = j
        continue
      }
    }
    const line = lines[i]!
    parts.push(line.text, line.eol)
    i += 1
  }
  return changed ? parts.join('') : text
}
