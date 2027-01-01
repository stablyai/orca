import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from './markdown-code-span-scanner'
import { forEachMarkdownLine, hasBacktick } from './markdown-fence-scanner'

type CodeFence = {
  start: number
  end: number
  run: string
  nested: boolean
  quoteDepth: number
  column: number
  contentColumn: number
  hasOutdentedLine: boolean
  closesCleanly: boolean
}

// Quote and list markers, indentation, an optional checkbox, then the fence.
const FENCE_OPENING =
  /^((?:[ \t]*(?:>|[*+-][ \t]|\d{1,9}[.)][ \t]))*)([ \t]*)(?:\[[ xX]\][ \t]+)?(`{3,}|~{3,})/
const FENCE_CLOSING = /^[ \t]*(`{3,}(?!`)|~{3,}(?!~))[`~ \t]*$/

function measureIndent(text: string): number {
  let column = 0
  for (const character of text) {
    if (character !== ' ' && character !== '\t') {
      break
    }
    column += character === '\t' ? 4 - (column % 4) : 1
  }
  return column
}

function stripQuoteMarkers(line: string, depth: number): string | null {
  let rest = line
  for (let level = 0; level < depth; level += 1) {
    const marker = /^[ \t]*> ?/.exec(rest)
    if (!marker) {
      return null
    }
    rest = rest.slice(marker[0].length)
  }
  return rest
}

function readFenceOpening(content: string, line: string, start: number): CodeFence | null {
  const opening = FENCE_OPENING.exec(line)
  if (!opening) {
    return null
  }
  const [prefix, containers, indent, run] = opening
  if (run.startsWith('`') && hasBacktick(line, prefix.length, line.length)) {
    return null
  }
  const column = measureIndent((containers + indent).replace(/^.*> ?/, '').replace(/[^ \t]/g, ' '))
  const isIndented = column > 3
  return {
    start,
    end: content.length,
    run,
    nested: containers !== '' || isIndented,
    quoteDepth: containers.split('>').length - 1,
    column,
    // Without its own marker, an indented fence may sit in an item whose content starts at column 2.
    contentColumn: /[ \t]$/.test(containers) ? column : isIndented ? 2 : 0,
    hasOutdentedLine: false,
    closesCleanly: false
  }
}

/** One ordered scan, so the closer of a nested fence never reads as the opener of another. */
function scanCodeFences(content: string): CodeFence[] {
  const fences: CodeFence[] = []
  let open: CodeFence | null = null

  forEachMarkdownLine(content, (lineStart, lineEnd, nextLineStart) => {
    const line = content.slice(lineStart, lineEnd)
    if (open) {
      const code = stripQuoteMarkers(line, open.quoteDepth)
      if (code?.trim() === '') {
        return
      }
      const column = code === null ? -1 : measureIndent(code)
      open.hasOutdentedLine ||= column < open.column
      if (code !== null && column >= open.contentColumn) {
        if (FENCE_CLOSING.exec(code)?.[1].startsWith(open.run)) {
          const isAligned = open.nested ? column === open.column : column <= 3
          open.closesCleanly = isAligned && !open.hasOutdentedLine && /^ *[`~]+ *$/.test(code)
          open.end = nextLineStart
          open = null
        }
        return
      }
      open.end = lineStart
    }
    open = readFenceOpening(content, line, lineStart)
    if (open) {
      fences.push(open)
    }
  })
  return fences
}

/**
 * Replaces each `<` inside inline and top-level fenced code, keeping offsets, so tag scans see only real tags.
 * Nested fences stay visible, as does everything from the first fence whose end is unclear.
 */
export function maskMarkdownCodeTags(content: string, inlineOnly = false): string {
  if (!content.includes('<') || !/`|~~~/.test(content)) {
    return content
  }
  const scanner = createMarkdownCodeSpanScanner(content)
  const parts: string[] = []
  let copied = 0
  const maskRange = (start: number, end: number): void => {
    // Not a space: that could turn a code line into a closing fence for a later scan.
    parts.push(content.slice(copied, start), content.slice(start, end).replaceAll('<', '_'))
    copied = end
  }
  const maskSpans = (start: number, end: number): void => {
    // Searching the whole document from every fence would be quadratic.
    const prose = content.slice(0, end)
    let index = prose.indexOf('`', start)
    while (index !== -1) {
      const spanEnd = scanner.findSpanEnd(index)
      // The rich-mode check reads inline code line by line, so a wrapped span stays visible.
      if (spanEnd !== null && !/[\r\n]/.test(content.slice(index, spanEnd))) {
        maskRange(index, spanEnd)
      }
      index = prose.indexOf('`', spanEnd ?? skipMarkdownBacktickRun(content, index))
    }
  }
  let proseStart = 0
  for (const fence of inlineOnly ? [] : scanCodeFences(content)) {
    maskSpans(proseStart, fence.start)
    if (!fence.closesCleanly) {
      return parts.join('') + content.slice(copied)
    }
    if (!fence.nested) {
      maskRange(fence.start, fence.end)
    }
    proseStart = fence.end
  }
  maskSpans(proseStart, content.length)
  return parts.join('') + content.slice(copied)
}

/** Whether `tag` occurs in a nested fence, whose code maskMarkdownCodeTags leaves visible. */
export function hasTagInNestedFence(content: string, tag: RegExp): boolean {
  return (
    /`{3}|~{3}/.test(content) &&
    content.search(tag) !== -1 &&
    scanCodeFences(content).some(
      ({ nested, start, end }) => nested && content.slice(start, end).search(tag) !== -1
    )
  )
}
