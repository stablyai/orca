import {
  foldedProseSpans,
  indexCodeSpans,
  isEscapedAt,
  matchAngleToken
} from './markdown-plain-delimiters'
import { fenceLanguageEnd, linkEndOf, precomputeLinks } from './markdown-plain-inline'
import {
  appendProse,
  findUnescapedPipes,
  isTableDelimiter,
  type BlockLine
} from './markdown-plain-tables'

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

/** Tells table text from a fence marker. Ask in text order: a table that ended is not looked at again. */
function createFoldedTableCells(text: string, spans: Map<number, number>) {
  const tables = foldedTableSpans(text, foldedProseSpans(text, spans, '|'))
  const following = /~{3,}/g
  following.lastIndex = tables[0]?.end ?? text.length
  const wrapsTable = following.test(text) && !/\S/.test(text[following.lastIndex] ?? '')
  const lastMarker = text.lastIndexOf('~~~')
  let tableIndex = 0
  return {
    isAfterTable: () => tableIndex > 0,
    nextTableStart: () => tables[tableIndex]?.start,
    isCell(at: number, body = at, markdownFence = false): boolean {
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
  }
}

/** Finds where the link that opens at a `[` ends; -1 when it is none. */
function createLinkEndFinder(text: string, spans: Map<number, number>) {
  const proseSpans = foldedProseSpans(text, spans, '[')
  const links = precomputeLinks(text, text, spans, false)
  let localLinks: typeof links | undefined
  const linkAt = (at: number, index: typeof links) => {
    const close = index.closeBracket.get(at)
    return close === undefined ? -1 : linkEndOf(text, at, close, index, text.length, undefined)
  }
  return (at: number): number => {
    const end = linkAt(at, links)
    if (end >= 0 || proseSpans === spans) {
      return end
    }
    localLinks ??= precomputeLinks(text, text, proseSpans, false)
    return linkAt(at, localLinks)
  }
}

/** Finds the `~~~` that closes a fence. Each search resumes after the last fence. */
function createFenceCloseFinder(text: string, tables: ReturnType<typeof createFoldedTableCells>) {
  const closes = /\s(~{3,})(?=\s|$)/g
  return (body: number, length: number, explicit: boolean, markdownFence: boolean) => {
    const afterTable = tables.isAfterTable()
    const tableStart = tables.nextTableStart()
    closes.lastIndex = body - 1
    for (let match = closes.exec(text); match; match = closes.exec(text)) {
      const at = match.index + 1
      if (match[1].length < length || tables.isCell(at, explicit ? body : at, markdownFence)) {
        continue
      }
      if (text[body] !== '|') {
        return { start: at, end: closes.lastIndex }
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
      return { start: at, end: closes.lastIndex }
    }
    return null
  }
}

// Recover code before inline markup can pair across it.
export function appendFoldedFences(blocks: BlockLine[], text: string): void {
  // A literal backtick inside a tilde fence can't consume an opening backtick in later prose.
  const spans = indexCodeSpans(text, true)
  const tables = createFoldedTableCells(text, spans)
  const findLinkEnd = createLinkEndFinder(text, spans)
  const lastCommentClose = text.lastIndexOf('-->')
  const findClose = createFenceCloseFinder(text, tables)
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
      skipUntil = findLinkEnd(index)
      continue
    }
    if (tables.isCell(index) || (index > 0 && !/\s/.test(text[index - 1]))) {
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
    if (!closing && !knownLanguage && (attached || index > 0)) {
      // Searching the same suffix again for a shorter fence could become quadratic.
      break
    }
    if (closing?.start === body && !knownLanguage) {
      skipUntil = closing.end
      continue
    }
    if (index > start) {
      appendProse(blocks, text.slice(start, index).trimStart())
    }
    blocks.push({
      text: text.slice(body, closing ? closing.start : text.length).trim(),
      isCode: true
    })
    start = closing ? closing.end : text.length
  }
  if (start < text.length) {
    appendProse(blocks, text.slice(start).trim())
  }
}
