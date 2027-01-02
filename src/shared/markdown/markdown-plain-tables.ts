import { BLOCK_LINE_START, THEMATIC_BREAK } from './markdown-block-prefix'
import { indexCodeSpans } from './markdown-plain-delimiters'

const TABLE_DELIM_CELL = /^:?-+:?$/
const TABLE_SINGLE_DELIM_CELL = /^:?-{3,}:?$/

export type BlockLine = { text: string; isCode: boolean; pipes?: number[] }

export function appendProse(blocks: BlockLine[], text: string): void {
  for (const row of expandFlattenedTableLine(text) ?? [{ text, isCode: false }]) {
    blocks.push(row)
  }
}

export function findUnescapedPipes(text: string, spans?: Map<number, number>): number[] {
  if (!text.includes('|')) {
    return []
  }
  const codeSpans = spans ?? indexCodeSpans(text)
  const positions: number[] = []
  for (let index = 0; index < text.length;) {
    const skip = text[index] === '\\' && index + 1 < text.length ? index + 2 : codeSpans.get(index)
    if (skip !== undefined) {
      index = skip
      continue
    }
    if (text[index] === '|') {
      positions.push(index)
    }
    index += 1
  }
  return positions
}

/** Structured session summaries flatten newlines to spaces; recover pipe-delimited table rows before stripping. */
function expandFlattenedTableLine(trimmed: string): BlockLine[] | null {
  const pipes = findUnescapedPipes(trimmed)
  const rowBreaks: number[] = []
  for (let p = 0; p + 1 < pipes.length; p += 1) {
    if (!/\S/.test(trimmed.slice(pipes[p] + 1, pipes[p + 1]))) {
      rowBreaks.push(p)
    }
  }
  if (pipes.length < 4 || rowBreaks.length === 0) {
    return null
  }
  const prefix = trimmed.slice(0, pipes[0]).trim()
  const rows: string[] = []
  let rowStart = pipes[0]
  for (const breakIndex of rowBreaks) {
    rows.push(trimmed.slice(rowStart, pipes[breakIndex] + 1).trim())
    rowStart = pipes[breakIndex + 1]
  }
  const delimRow = rows.find((row) => isTableDelimiter(row))
  const delimCells = delimRow ? splitTableCells(delimRow).length : 0
  const lastPipe = pipes.at(-1)!
  const trailing = trimmed.slice(lastPipe + 1).trim()
  const splitSuffix =
    Boolean(trailing) && delimCells > 0 && pipes.length - 1 - rowBreaks.at(-1)! >= delimCells + 1
  rows.push(trimmed.slice(rowStart, splitSuffix ? lastPipe + 1 : undefined).trim())
  if (!delimRow && !isTableDelimiter(rows.at(-1)!)) {
    return null
  }
  return [
    ...(prefix ? [{ text: prefix, isCode: false }] : []),
    ...rows.map((text) => ({ text, isCode: false })),
    ...(splitSuffix ? [{ text: trailing, isCode: false }] : [])
  ]
}

export function findTableRows(blocks: readonly BlockLine[]): Set<number> {
  const rows = new Set<number>()
  let markedBodyThrough = 0
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].isCode) {
      continue
    }
    const pipes = (blocks[i].pipes ??= findUnescapedPipes(blocks[i].text))
    if (!isTableDelimiter(blocks[i].text, pipes)) {
      continue
    }
    rows.add(i)
    if (i > 0 && canBeTableContentRow(blocks[i - 1])) {
      rows.add(i - 1)
    }
    if (i >= markedBodyThrough) {
      let body = i + 1
      while (body < blocks.length && canBeTableContentRow(blocks[body])) {
        rows.add(body)
        body += 1
      }
      markedBodyThrough = body
    }
  }
  return rows
}

function canBeTableContentRow(line: BlockLine): boolean {
  return (
    !line.isCode &&
    Boolean(line.text) &&
    !THEMATIC_BREAK.test(line.text) &&
    !BLOCK_LINE_START.test(line.text) &&
    (line.pipes ??= findUnescapedPipes(line.text)).length >= 1
  )
}

export function splitTableCells(trimmed: string, pipes = findUnescapedPipes(trimmed)): string[] {
  const raw: string[] = []
  let s = 0
  for (const pipe of pipes) {
    raw.push(trimmed.slice(s, pipe))
    s = pipe + 1
  }
  raw.push(trimmed.slice(s))
  const start = trimmed.startsWith('|') && !raw[0].trim() ? 1 : 0
  const dropEnd = raw.length > start && !raw.at(-1)!.trim() && pipes.at(-1) === trimmed.length - 1
  return raw.slice(start, dropEnd ? -1 : undefined).map((cell) => cell.trim())
}

export function isTableDelimiter(trimmed: string, pipes = findUnescapedPipes(trimmed)): boolean {
  const cells = pipes.length > 0 ? splitTableCells(trimmed, pipes) : []
  const hasOuterPipes = trimmed.startsWith('|') && pipes.at(-1) === trimmed.length - 1
  return cells.length === 1
    ? (hasOuterPipes ? TABLE_DELIM_CELL : TABLE_SINGLE_DELIM_CELL).test(cells[0])
    : cells.length > 1 && cells.every((cell) => TABLE_DELIM_CELL.test(cell))
}
