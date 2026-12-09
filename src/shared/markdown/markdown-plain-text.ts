import { createMarkdownFenceTracker } from './markdown-fence-scanner'
import { indexCodeSpans } from './markdown-plain-delimiters'
import { stripInlineMarkdown } from './markdown-plain-inline'

const THEMATIC_BREAK = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/
const SETEXT_UNDERLINE = /^(?:=+|-+)$/
const LINK_REF_DEF =
  /^\[([^\]]+)\]:\s+(?:<[^>\s]+>|https?:\/\/\S+|mailto:\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/i
const BARE_FENCE_OPENER = /^[ ]{0,3}(?:`{3,}|~{3,})[ \t]*(?:[a-z0-9_+.#-]+[ \t]*)?$/i
const BLOCK_LINE_START = /^(?:>(?:[\s>]|$)|#{1,6}(?:\s+|$)|(?:[-*+]|\d{1,9}[.)])\s+)/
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
  const refDefs = new Set<string>()
  for (let i = 0; i < blocks.length; i += 1) {
    const match = !blocks[i].isCode && !tableRows.has(i) ? LINK_REF_DEF.exec(blocks[i].text) : null
    if (match) {
      refDefs.add(match[1].trim().toLowerCase())
    }
  }
  const parts: string[] = []
  let paragraph: string[] = []
  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      parts.push(stripInlineMarkdown(paragraph.join(' '), refDefs))
      paragraph = []
    }
  }
  for (let index = 0; index < blocks.length; index += 1) {
    const line = blocks[index]
    const isTable = !line.isCode && tableRows.has(index)
    if (
      !line.isCode &&
      (!line.text ||
        THEMATIC_BREAK.test(line.text) ||
        (!isTable && LINK_REF_DEF.test(line.text)) ||
        (paragraph.length > 0 && SETEXT_UNDERLINE.test(line.text)))
    ) {
      flushParagraph()
    } else if (line.isCode || isTable || BLOCK_LINE_START.test(line.text)) {
      flushParagraph()
      parts.push(
        line.isCode
          ? line.text
          : isTable
            ? formatTableRow(line, refDefs)
            : formatBlockPrefixLine(line.text, refDefs)
      )
    } else {
      // Keep soft line breaks in the same paragraph together so inline spans like `**a\nb**` still pair.
      paragraph.push(line.text)
    }
  }
  flushParagraph()
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
}

function collectBlockLines(markdown: string): BlockLine[] {
  const rawLines = markdown.split(/\r?\n|\r/)
  const fence = createMarkdownFenceTracker()
  const blocks: BlockLine[] = []
  let quoteDepth = 0

  for (const rawLine of rawLines) {
    const wasInside = fence.insideFence
    // Emit a paragraph break on fence transitions so empty fences still separate surrounding prose.
    if (wasInside || rawLines.length > 1 || BARE_FENCE_OPENER.test(rawLine)) {
      fence.consume(rawLine)
      if (wasInside !== fence.insideFence) {
        quoteDepth = 0
        blocks.push({ text: '', isCode: false })
        continue
      }
    }
    if (fence.insideFence) {
      blocks.push({ text: rawLine.trim(), isCode: true })
      continue
    }
    let unquoted = rawLine.trim()
    let depth = 0
    while (unquoted.startsWith('>') && (unquoted.length === 1 || /[\s>]/.test(unquoted[1]))) {
      depth += 1
      unquoted = unquoted.slice(1).trimStart()
    }
    if (depth !== quoteDepth) {
      blocks.push({ text: '', isCode: false })
      quoteDepth = depth
    }
    const expanded = expandFlattenedTableLine(unquoted)
    if (expanded) {
      for (const item of expanded) {
        blocks.push(item)
      }
    } else {
      blocks.push({ text: unquoted, isCode: false })
    }
  }
  return blocks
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

function findTableRows(blocks: readonly BlockLine[]): Set<number> {
  const rows = new Set<number>()
  let markedBodyThrough = 0
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].isCode) {
      continue
    }
    const pipes = (blocks[i].pipes ??= findUnescapedPipes(blocks[i].text))
    if (blocks[i].text.startsWith('|') && pipes.length >= 2) {
      rows.add(i)
    }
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

function splitTableCells(trimmed: string, pipes = findUnescapedPipes(trimmed)): string[] {
  const rawCells: string[] = []
  let cellStart = 0
  for (const pipe of pipes) {
    rawCells.push(trimmed.slice(cellStart, pipe))
    cellStart = pipe + 1
  }
  rawCells.push(trimmed.slice(cellStart))
  const start = trimmed.startsWith('|') && !rawCells[0].trim() ? 1 : 0
  const dropEnd =
    rawCells.length > start && !rawCells.at(-1)!.trim() && pipes.at(-1) === trimmed.length - 1
  return rawCells.slice(start, dropEnd ? -1 : undefined).map((cell) => cell.trim())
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

function formatTableRow(line: BlockLine, refDefs: ReadonlySet<string>): string {
  const pipes = (line.pipes ??= findUnescapedPipes(line.text))
  return isTableDelimiter(line.text, pipes)
    ? ''
    : splitTableCells(line.text, pipes)
        .map((c) => stripInlineMarkdown(c, refDefs))
        .join(' ')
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

function formatBlockPrefixLine(trimmed: string, refDefs: ReadonlySet<string>): string {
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
    const body = text.slice(list[0].length)
    text = body.replace(/^\[[ xX]\]\s+/, '').trimStart()
  }
  return text
    ? stripInlineMarkdown(isHeading ? stripTrailingHeadingHashes(text) : text, refDefs)
    : ''
}
