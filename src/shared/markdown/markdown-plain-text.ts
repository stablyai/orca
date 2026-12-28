import { createHtmlBlockTracker } from './markdown-html-block'
import { INDENTED_CODE } from './markdown-code-span-scanner'
import {
  createMarkdownFenceTracker,
  getMarkdownFenceRanges,
  skipMarkdownLineBreak
} from './markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from './markdown-indented-code-cursor'
import {
  findHtmlCommentEnd,
  indexCodeSpans,
  isEscapedAt,
  matchAngleToken
} from './markdown-plain-delimiters'
import {
  fenceLanguageEnd,
  precomputeLinks,
  linkEndOf,
  stripInlineMarkdown
} from './markdown-plain-inline'

const THEMATIC_BREAK = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/
const SETEXT_UNDERLINE = /^(?:=+|-+)$/
const LINK_REF_DEF =
  /^\[([^\]]+)\]:\s+(?:<[^>\s]+>|https?:\/\/\S+|mailto:\S+|(?:\.{1,2}\/|\/|#)\S*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/i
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
      parts.push(stripInlineMarkdown(paragraph.join('\n'), refDefs))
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
  const lastCommentLine =
    rawLines.length > 1 && markdown.includes('<!--')
      ? rawLines.findLastIndex((raw) => raw.includes('-->'))
      : -1
  let fence = createMarkdownFenceTracker()
  const blocks: BlockLine[] = []
  let quoteDepth = 0
  let fenceQuoteDepth = 0
  let inHtmlComment = false
  let commentQuoteDepth = 0
  const html = createHtmlBlockTracker()
  let isIndentedCode: ReturnType<typeof createMarkdownIndentedCodeCursor> | undefined
  let nextLineStart = 0
  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
    let line = rawLines[lineIndex]
    const lineStart = nextLineStart
    nextLineStart = skipMarkdownLineBreak(markdown, lineStart + line.length)
    let depth = 0
    const maxDepth = fence.insideFence
      ? fenceQuoteDepth
      : inHtmlComment
        ? commentQuoteDepth
        : Infinity
    while (depth < maxDepth) {
      const m = /^[ ]{0,3}>(?:[ \t]|(?=>|$))/.exec(line)
      if (!m) {
        break
      }
      depth += 1
      line = line.slice(m[0].length)
    }
    if (fence.insideFence && depth < fenceQuoteDepth) {
      fence = createMarkdownFenceTracker()
      fenceQuoteDepth = 0
      blocks.push({ text: '', isCode: false })
    }
    if (inHtmlComment && depth !== commentQuoteDepth) {
      inHtmlComment = false
    }
    // Indented lines inside a raw HTML block are not code.
    const isHtmlBlock = html.consume(rawLines[lineIndex], !fence.insideFence && !inHtmlComment)
    if (inHtmlComment) {
      const close = line.indexOf('-->')
      if (close === -1) {
        continue
      }
      inHtmlComment = false
      line = line.slice(close + 3)
      if (!line.trim()) {
        continue
      }
    }
    const wasInside = fence.insideFence
    if (wasInside || rawLines.length > 1 || BARE_FENCE_OPENER.test(line)) {
      fence.consume(line)
      if (wasInside !== fence.insideFence) {
        fenceQuoteDepth = fence.insideFence ? depth : 0
        quoteDepth = fence.insideFence ? 0 : depth
        blocks.push({ text: '', isCode: false })
        continue
      }
    }
    if (fence.insideFence) {
      blocks.push({ text: line.trim(), isCode: true })
      continue
    }
    if (depth === 0 && !isHtmlBlock && line.trim() && INDENTED_CODE.test(line)) {
      isIndentedCode ??= createMarkdownIndentedCodeCursor(
        markdown,
        getMarkdownFenceRanges(markdown)
      )
      if (isIndentedCode(lineStart)) {
        blocks.push({ text: line.trim(), isCode: true })
        continue
      }
    }
    if (depth !== quoteDepth) {
      blocks.push({ text: '', isCode: false })
      quoteDepth = depth
    }
    const unquoted = line.trim()
    const commentStart = unquoted.replace(/^(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    if (
      lineIndex < lastCommentLine &&
      commentStart.startsWith('<!--') &&
      findHtmlCommentEnd(commentStart, 0, commentStart.lastIndexOf('-->')) === -1
    ) {
      inHtmlComment = true
      commentQuoteDepth = depth
      blocks.push({ text: '', isCode: false })
      continue
    }
    if (rawLines.length === 1 && unquoted.includes('~~~')) {
      appendFoldedFences(blocks, unquoted)
    } else {
      appendProse(blocks, unquoted)
    }
  }
  return blocks
}

function appendProse(blocks: BlockLine[], text: string): void {
  for (const row of expandFlattenedTableLine(text) ?? [{ text, isCode: false }]) {
    blocks.push(row)
  }
}

// A folded table starts at its header, even if an earlier code block also contains pipes.
function foldedTableSpan(text: string): [number, number] | null {
  const pipes = findUnescapedPipes(text)
  let row = 0
  let width = 0
  let start = -1
  let end = -1
  for (let i = 0; i < pipes.length; i++) {
    if (i + 1 < pipes.length && /\S/.test(text.slice(pipes[i] + 1, pipes[i + 1]))) {
      continue
    }
    if (width) {
      end = pipes[Math.min(i, row + width)] + 1
      if (i > row + width) {
        break
      }
    } else if (row && i > row && isTableDelimiter(text.slice(pipes[row], pipes[i] + 1))) {
      width = i - row
      start = pipes[Math.max(0, row - 1 - width)]
      end = pipes[i] + 1
    }
    row = i + 1
  }
  return width ? [start, end] : null
}

function surroundedByPipes(text: string, start: number, end: number): boolean {
  while (start > 0 && /\s/.test(text[start - 1])) {
    start--
  }
  while (end < text.length && /\s/.test(text[end])) {
    end++
  }
  return text[start - 1] === '|' && text[end] === '|'
}

// Recover code before inline markup can pair across it. Each search resumes after the last fence.
function appendFoldedFences(blocks: BlockLine[], text: string): void {
  const table = foldedTableSpan(text)
  const cell = (at: number) => table && table[0] <= at && at < table[1]
  // A literal backtick inside a tilde fence can't consume an opening backtick in later prose.
  const spans = indexCodeSpans(text, true)
  const links = precomputeLinks(text, text, spans, false)
  const lastCommentClose = text.lastIndexOf('-->')
  const closes = /\s(~{3,})(?=\s|$)/g
  let start = 0
  let skipUntil = 0
  for (const { index, 0: marker } of text.matchAll(/<|\[|`+|~{3,}/g)) {
    if (index < start || index < skipUntil) {
      continue
    }
    const escaped = isEscapedAt(text, index)
    if (marker[0] === '`') {
      const offset = escaped ? 1 : 0
      skipUntil = spans.get(index + offset) ?? 0
      if (!skipUntil && marker.length - offset >= 3) {
        break
      }
      continue
    }
    if (escaped) {
      continue
    }
    if (marker === '<') {
      skipUntil = matchAngleToken(text, index, lastCommentClose)?.end ?? 0
      continue
    }
    if (marker === '[') {
      const close = links.closeBracket.get(index)
      if (close !== undefined) {
        skipUntil = linkEndOf(text, index, close, links, text.length, undefined)
      }
      continue
    }
    if (cell(index) || (index > 0 && !/\s/.test(text[index - 1]))) {
      continue
    }
    const end = index + marker.length
    let info = end
    while (info < text.length && /\s/.test(text[info])) {
      info++
    }
    const attached = info === end
    // After folding, the first word after a space can be a command such as `go test`.
    const body = attached ? fenceLanguageEnd(text, info, true) : info
    if (attached && body === end) {
      continue
    }
    closes.lastIndex = body - 1
    let closing = -1
    for (let match = closes.exec(text); match; match = closes.exec(text)) {
      const at = match.index + 1
      if (match[1].length < marker.length || cell(at)) {
        continue
      }
      if (
        text[body] === '|' &&
        (!table || table[0] < body) &&
        surroundedByPipes(text, at, closes.lastIndex)
      ) {
        continue
      }
      closing = at
      break
    }
    const knownLanguage = attached && fenceLanguageEnd(text, info) > info
    if (closing < 0 && !knownLanguage && (attached || index > 0)) {
      // Searching the same suffix again for a shorter fence could become quadratic.
      break
    }
    if (closing === body && !knownLanguage) {
      skipUntil = closes.lastIndex
      continue
    }
    if (index > start) {
      appendProse(blocks, text.slice(start, index).trimStart())
    }
    blocks.push({
      text: text.slice(body, closing < 0 ? text.length : closing).trim(),
      isCode: true
    })
    start = closing < 0 ? text.length : closes.lastIndex
  }
  if (start < text.length) {
    appendProse(blocks, text.slice(start).trim())
  }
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

function isTableDelimiter(trimmed: string, pipes = findUnescapedPipes(trimmed)): boolean {
  const cells = pipes.length > 0 ? splitTableCells(trimmed, pipes) : []
  const hasOuterPipes = trimmed.startsWith('|') && pipes.at(-1) === trimmed.length - 1
  return cells.length === 1
    ? (hasOuterPipes ? TABLE_DELIM_CELL : TABLE_SINGLE_DELIM_CELL).test(cells[0])
    : cells.length > 1 && cells.every((cell) => TABLE_DELIM_CELL.test(cell))
}

function formatTableRow(line: BlockLine, refDefs: ReadonlySet<string>): string {
  const pipes = (line.pipes ??= findUnescapedPipes(line.text))
  return isTableDelimiter(line.text, pipes)
    ? ''
    : splitTableCells(line.text, pipes)
        .map((c) => stripInlineMarkdown(c.replace(/\\\|/g, '|'), refDefs))
        .join(' ')
}

function stripTrailingHeadingHashes(text: string): string {
  const t = text.trimEnd()
  let end = t.length
  while (end > 0 && t[end - 1] === '#') {
    end -= 1
  }
  return end < t.length && end > 0 && /[ \t]/.test(t[end - 1]) ? t.slice(0, end).trimEnd() : text
}

function formatBlockPrefixLine(trimmed: string, refDefs: ReadonlySet<string>): string {
  let text = trimmed
  let isHeading = false
  for (;;) {
    if (text[0] === '>' && (!text[1] || /[\s>]/.test(text[1]))) {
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
  return text
    ? stripInlineMarkdown(isHeading ? stripTrailingHeadingHashes(text) : text, refDefs)
    : ''
}
