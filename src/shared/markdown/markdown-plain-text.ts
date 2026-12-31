import { isGitHubCalloutMarker } from './github-callout-marker-line'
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
  foldedProseSpans,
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
  let canSetext = false
  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      parts.push(stripInlineMarkdown(paragraph.join('\n'), refDefs))
      paragraph = []
      canSetext = false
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
        (canSetext && SETEXT_UNDERLINE.test(line.text)))
    ) {
      flushParagraph()
    } else if (line.isCode || isTable) {
      flushParagraph()
      parts.push(line.isCode ? line.text : formatTableRow(line, refDefs))
    } else if (BLOCK_LINE_START.test(line.text)) {
      flushParagraph()
      const { text, isHeading } = stripBlockPrefix(line.text)
      if (text && isHeading) {
        parts.push(stripInlineMarkdown(stripTrailingHeadingHashes(text), refDefs))
      } else if (text) {
        paragraph.push(text)
      }
    } else {
      // Keep soft line breaks in the same paragraph together so inline spans like `**a\nb**` still pair.
      paragraph.push(line.text)
      canSetext = true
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
    // An alert's marker names its kind; the alert draws it as a title, so it is not one of the words.
    const unquoted = !isHtmlBlock && isGitHubCalloutMarker(rawLines, lineIndex) ? '' : line.trim()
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

// Use each delimiter to recover its own header and width after earlier tables or code.
function foldedTableSpans(text: string, spans: Map<number, number>) {
  const pipes = findUnescapedPipes(text, spans)
  const tables: { start: number; firstContent: number; firstCellEnd: number; end: number }[] = []
  let row = 0
  let width = 0
  for (let i = 0; i < pipes.length; i++) {
    if (i + 1 < pipes.length && /\S/.test(text.slice(pipes[i] + 1, pipes[i + 1]))) {
      continue
    }
    // A dash after an empty cell can look like a narrower delimiter row.
    if (row && i - row >= (width || 1) && isTableDelimiter(text.slice(pipes[row], pipes[i] + 1))) {
      width = i - row
      let header = Math.max(0, row - 1 - width)
      // A header missing its leading pipe cannot borrow the previous table's closing pipe.
      if (tables.at(-1)?.end === pipes[header] + 1) {
        header++
      }
      const start = pipes[header]
      let firstContent = start + 1
      while (firstContent < pipes[header + 1] && /\s/.test(text[firstContent])) {
        firstContent++
      }
      tables.push({ start, firstContent, firstCellEnd: pipes[header + 1], end: pipes[i] + 1 })
    } else if (width) {
      tables.at(-1)!.end = pipes[Math.min(i, row + width)] + 1
      if (i > row + width) {
        width = 0
      }
    }
    row = i + 1
  }
  return tables
}

// Recover code before inline markup can pair across it. Each search resumes after the last fence.
function appendFoldedFences(blocks: BlockLine[], text: string): void {
  // A literal backtick inside a tilde fence can't consume an opening backtick in later prose.
  const spans = indexCodeSpans(text, true)
  const tables = foldedTableSpans(text, foldedProseSpans(text, spans, '|'))
  const following = /~{3,}/g
  following.lastIndex = tables[0]?.end ?? text.length
  const wrapsTable = following.test(text) && !/\S/.test(text[following.lastIndex] ?? '')
  const lastMarker = text.lastIndexOf('~~~')
  let tableIndex = 0
  const cell = (at: number, body = at, markdownFence = false) => {
    while (tableIndex < tables.length && tables[tableIndex].end <= at) {
      tableIndex++
    }
    const table = tables[tableIndex]
    if (!table || table.start > at) {
      return false
    }
    // An incomplete header may borrow a command pipe. Its first cell is then still code.
    return (
      at >= table.firstCellEnd ||
      (at === table.firstContent &&
        (body >= table.start || /^~+\s*$/.test(text.slice(at, table.firstCellEnd)))) ||
      (tableIndex === 0 && (body >= table.start || wrapsTable)) ||
      ((body === table.start || markdownFence) && table.end <= lastMarker)
    )
  }
  const proseSpans = foldedProseSpans(text, spans, '[')
  const links = precomputeLinks(text, text, spans, false)
  let localLinks: typeof links | undefined
  const linkAt = (at: number, index: typeof links) => {
    const close = index.closeBracket.get(at)
    return close === undefined ? -1 : linkEndOf(text, at, close, index, text.length, undefined)
  }
  const lastCommentClose = text.lastIndexOf('-->')
  const closes = /\s(~{3,})(?=\s|$)/g
  const findClose = (body: number, length: number, explicit: boolean, markdownFence: boolean) => {
    const afterTable = tableIndex > 0
    const tableStart = tables[tableIndex]?.start
    closes.lastIndex = body - 1
    for (let match = closes.exec(text); match; match = closes.exec(text)) {
      const at = match.index + 1
      if (match[1].length < length || cell(at, explicit ? body : at, markdownFence)) {
        continue
      }
      if (text[body] !== '|') {
        return at
      }
      let left = at
      let right = closes.lastIndex
      while (left > 0 && /\s/.test(text[left - 1])) {
        left--
      }
      while (right < text.length && /\s/.test(text[right])) {
        right++
      }
      // A marker between pipes can end a command just before the next table.
      if (
        text[left - 1] === '|' &&
        text[right] === '|' &&
        (tableStart === undefined ||
          (right !== tableStart && (left - 1 === body || (afterTable && body < tableStart))))
      ) {
        continue
      }
      return at
    }
    return -1
  }
  let start = 0
  let skipUntil = 0
  for (const { index, 0: marker } of text.matchAll(/<|\[|`+|~{3,}/g)) {
    if (index < Math.max(start, skipUntil)) {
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
      skipUntil = linkAt(index, links)
      if (skipUntil < 0 && proseSpans !== spans) {
        localLinks ??= precomputeLinks(text, text, proseSpans, false)
        skipUntil = linkAt(index, localLinks)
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
    const markdown = /^(?:md|markdown)$/i.test(text.slice(info, body).trimEnd())
    const closing = findClose(body, marker.length, attached || index === 0, markdown)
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

function findUnescapedPipes(text: string, spans?: Map<number, number>): number[] {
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

export function isTableDelimiter(trimmed: string, pipes = findUnescapedPipes(trimmed)): boolean {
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

function stripBlockPrefix(trimmed: string): { text: string; isHeading: boolean } {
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
  return { text, isHeading }
}
