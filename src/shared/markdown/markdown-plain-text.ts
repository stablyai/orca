import { createMarkdownFenceTracker } from './markdown-fence-scanner'
import { indexCodeSpans } from './markdown-plain-delimiters'
import { stripInlineMarkdown } from './markdown-plain-inline'

const THEMATIC_BREAK = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/
const SETEXT_UNDERLINE = /^(?:=+|-+)$/
const LINK_REF_DEF =
  /^\[[^\]]+\]:\s+(?:<[^>\s]+>|https?:\/\/\S+|mailto:\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/i
const BARE_FENCE_OPENER = /^[ ]{0,3}(?:`{3,}|~{3,})[ \t]*[a-z0-9_+.#-]*[ \t]*$/i
const TABLE_DELIM_CELL = /^:?-+:?$/
const TABLE_SINGLE_DELIM_CELL = /^:?-{3,}:?$/

type BlockLine = { text: string; isCode: boolean; pipes?: number[] }

/** Convert Markdown prose (multiline or whitespace-flattened) to a single-line plain preview in O(n) time. */
export function markdownPlainText(markdown: string): string {
  if (!markdown) {
    return ''
  }
  const blocks = collectBlockLines(markdown)
  const tableRows = findTableRows(blocks)
  const parts: string[] = []
  let prevWasProse = false

  for (let index = 0; index < blocks.length; index += 1) {
    const line = blocks[index]
    if (
      line.isCode ||
      !line.text ||
      THEMATIC_BREAK.test(line.text) ||
      LINK_REF_DEF.test(line.text) ||
      (prevWasProse && SETEXT_UNDERLINE.test(line.text))
    ) {
      if (line.isCode && line.text) {
        parts.push(line.text)
      }
      prevWasProse = false
      continue
    }
    const isTable = tableRows.has(index)
    const rendered = isTable ? formatTableRow(line) : formatProseLine(line.text)
    if (rendered) {
      parts.push(rendered)
    }
    prevWasProse = !isTable && Boolean(rendered)
  }

  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function collectBlockLines(markdown: string): BlockLine[] {
  const rawLines = markdown.split(/\r?\n|\r/)
  const fence = createMarkdownFenceTracker()
  const blocks: BlockLine[] = []

  for (const rawLine of rawLines) {
    // Only open a block fence on a bare fence line (no inline code words on the same flattened line).
    if (
      (fence.insideFence || rawLines.length > 1 || BARE_FENCE_OPENER.test(rawLine)) &&
      fence.consume(rawLine)
    ) {
      continue
    }
    if (fence.insideFence) {
      blocks.push({ text: rawLine.trim(), isCode: true })
      continue
    }
    let unquoted = rawLine.trim()
    while (unquoted.startsWith('>') && (unquoted.length === 1 || /[\s>]/.test(unquoted[1]))) {
      unquoted = unquoted.slice(1).trimStart()
    }
    blocks.push(...(expandFlattenedTableLine(unquoted) ?? [{ text: unquoted, isCode: false }]))
  }
  return blocks
}

function pipesOf(line: BlockLine): number[] {
  return (line.pipes ??= findUnescapedPipes(line.text))
}

function findUnescapedPipes(text: string): number[] {
  if (!text.includes('|')) {
    return []
  }
  const codeSpans = indexCodeSpans(text)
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
  const delimiterRow = rows.find((row) => isTableDelimiter(row))
  const delimCells = delimiterRow ? splitTableCells(delimiterRow).length : 0
  const lastPipe = pipes.at(-1)!
  const trailingText = trimmed.slice(lastPipe + 1).trim()
  const splitSuffix =
    Boolean(trailingText) &&
    delimCells > 0 &&
    pipes.length - 1 - rowBreaks.at(-1)! >= delimCells + 1
  rows.push(trimmed.slice(rowStart, splitSuffix ? lastPipe + 1 : undefined).trim())
  if (!delimiterRow && !isTableDelimiter(rows.at(-1)!)) {
    return null
  }
  return [
    ...(prefix ? [{ text: prefix, isCode: false }] : []),
    ...rows.map((text) => ({ text, isCode: false })),
    ...(splitSuffix ? [{ text: trailingText, isCode: false }] : [])
  ]
}

function findTableRows(blocks: readonly BlockLine[]): Set<number> {
  const rows = new Set<number>()
  for (let i = 0; i < blocks.length; i += 1) {
    if (!blocks[i].isCode && blocks[i].text.startsWith('|') && pipesOf(blocks[i]).length >= 2) {
      rows.add(i)
    }
  }
  let markedBodyThrough = 0
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].isCode || !isTableDelimiter(blocks[i].text, pipesOf(blocks[i]))) {
      continue
    }
    rows.add(i)
    if (i > 0 && canBeTableContentRow(blocks[i - 1])) {
      rows.add(i - 1)
    }
    let body = Math.max(i + 1, markedBodyThrough)
    while (body < blocks.length && canBeTableContentRow(blocks[body])) {
      rows.add(body)
      body += 1
    }
    markedBodyThrough = body
  }
  return rows
}

function canBeTableContentRow(line: BlockLine): boolean {
  return (
    !line.isCode &&
    Boolean(line.text) &&
    !THEMATIC_BREAK.test(line.text) &&
    !/^(?:#{1,6}(?:\s+|$)|[-*+]\s+|\d{1,9}[.)]\s+)/.test(line.text) &&
    pipesOf(line).length >= 1
  )
}

function splitTableCells(trimmed: string, pipes = findUnescapedPipes(trimmed)): string[] {
  const rawCells: string[] = []
  let cellStart = 0
  for (const pipe of pipes) {
    rawCells.push(trimmed.slice(cellStart, pipe))
    cellStart = pipe + 1
  }
  rawCells.push(trimmed.slice(cellStart))
  const start = trimmed.startsWith('|') && rawCells[0].trim() === '' ? 1 : 0
  const end =
    rawCells.length > start && rawCells.at(-1)!.trim() === '' && pipes.at(-1) === trimmed.length - 1
      ? rawCells.length - 1
      : rawCells.length
  return rawCells.slice(start, end).map((cell) => cell.trim())
}

function isTableDelimiter(trimmed: string, pipes = findUnescapedPipes(trimmed)): boolean {
  const cells = pipes.length > 0 ? splitTableCells(trimmed, pipes) : []
  if (cells.length === 0) {
    return false
  }
  const hasOuterPipes = trimmed.startsWith('|') && pipes.at(-1) === trimmed.length - 1
  return cells.length === 1
    ? (hasOuterPipes ? TABLE_DELIM_CELL : TABLE_SINGLE_DELIM_CELL).test(cells[0])
    : cells.every((cell) => TABLE_DELIM_CELL.test(cell))
}

function formatTableRow(line: BlockLine): string {
  const pipes = pipesOf(line)
  return isTableDelimiter(line.text, pipes)
    ? ''
    : splitTableCells(line.text, pipes).map(stripInlineMarkdown).filter(Boolean).join(' ').trim()
}

function stripTrailingHeadingHashes(text: string): string {
  const trimmed = text.trimEnd()
  let end = trimmed.length
  while (end > 0 && trimmed[end - 1] === '#') {
    end -= 1
  }
  return end < trimmed.length && end > 0 && /[ \t]/.test(trimmed[end - 1])
    ? trimmed.slice(0, end).trimEnd()
    : text
}

function formatProseLine(trimmed: string): string {
  let text = trimmed
  let isHeading = false
  for (;;) {
    if (text.startsWith('>') && (text.length === 1 || /[\s>]/.test(text[1]))) {
      text = text.slice(1).trimStart()
      continue
    }
    const heading = /^#{1,6}(?:\s+|$)/.exec(text)
    if (heading) {
      isHeading = true
      text = text.slice(heading[0].length).trimStart()
      continue
    }
    const list = /^(?:[-*+]|\d{1,9}[.)])\s+/.exec(text)
    if (!list) {
      break
    }
    text = text
      .slice(list[0].length)
      .replace(/^\[[ xX]\]\s+/, '')
      .trimStart()
  }
  return text ? stripInlineMarkdown(isHeading ? stripTrailingHeadingHashes(text) : text) : ''
}
