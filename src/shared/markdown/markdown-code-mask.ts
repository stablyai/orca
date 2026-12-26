import {
  createMarkdownCodeSpanScanner,
  HEADING_OR_BREAK_LINE,
  splitBlockquotePrefix,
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
  /^((?:[ \t]*(?:>|[*+-][ \t]|\d{1,9}[.)][ \t]))*)([ \t]*)(\[[ xX]\][ \t]+)?(`{3,}|~{3,})/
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

// An unindented line can still be a lazy continuation of a list paragraph.
// Only a block boundary makes the next unindented paragraph independent.
type ProseContext = {
  paragraphDepth: number | null
  listDepth: number | null
  listIndent: number
}

function listIndentAt(context: ProseContext, depth: number): number {
  return context.listDepth !== null && depth <= context.listDepth ? context.listIndent : 0
}

// Four columns start a code block only at a block boundary, relative to the enclosing item.
function trackProse(context: ProseContext, line: string): boolean {
  const { depth, rest } = splitBlockquotePrefix(line)
  if (!rest.trim()) {
    context.paragraphDepth = null
    if (depth !== context.listDepth) {
      context.listDepth = null
    }
    return false
  }
  const indent = measureIndent(rest)
  const itemIndent = listIndentAt(context, depth)
  // A shallower quote can continue the paragraph without another > marker.
  const continues = context.paragraphDepth !== null && depth <= context.paragraphDepth
  if (!continues && indent >= itemIndent + 4) {
    return true
  }
  const marker = /^ *(?:[*+-]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(rest)
  if (HEADING_OR_BREAK_LINE.test(rest) || (continues && /^ {0,3}=+[ \t]*$/.test(rest))) {
    context.listDepth = null
    context.paragraphDepth = null
  } else if (marker && indent < itemIndent + 4) {
    context.listDepth = depth
    context.listIndent = measureIndent(marker[0].replace(/[^ \t]/g, ' '))
    context.paragraphDepth = depth
  } else {
    if (!itemIndent || (!continues && indent < itemIndent)) {
      context.listDepth = null
    }
    context.paragraphDepth = depth
  }
  return false
}

function readFenceOpening(
  content: string,
  line: string,
  start: number,
  context: ProseContext | null
): CodeFence | null {
  const opening = FENCE_OPENING.exec(line)
  if (!opening) {
    return null
  }
  const [prefix, containers, indent, checkbox, run] = opening
  const listMarker = /[ \t]$/.test(containers)
  if (context && checkbox && !listMarker) {
    return null
  }
  if (run.startsWith('`') && hasBacktick(line, prefix.length, line.length)) {
    return null
  }
  const column = measureIndent((containers + indent).replace(/^.*> ?/, '').replace(/[^ \t]/g, ' '))
  const isIndented = column > 3
  const quoteDepth = containers.split('>').length - 1
  // Four spaces continue prose, but may start a fence relative to a list item's indent.
  const itemIndent = context ? listIndentAt(context, quoteDepth) : 0
  if (context && isIndented && !listMarker && column >= itemIndent + 4) {
    return null
  }
  // The HTML guard keeps its conservative two-column list estimate. Decoration scans
  // know the current item's content column, including multi-digit ordered markers.
  const continuation = context ? (column >= itemIndent ? itemIndent : 0) : isIndented ? 2 : 0
  return {
    start,
    end: content.length,
    run,
    nested: containers !== '' || isIndented,
    quoteDepth,
    column,
    contentColumn: listMarker ? column : continuation,
    hasOutdentedLine: false,
    closesCleanly: false
  }
}

type CodeBlock = Pick<CodeFence, 'start' | 'end'>

/** Inline decorations skip indented blocks as well as fences. Tag protection only masks known fences. */
export function scanCodeBlocks(content: string, mode: 'inline'): CodeBlock[]
export function scanCodeBlocks(content: string): CodeFence[]
export function scanCodeBlocks(content: string, mode?: 'inline'): CodeBlock[] {
  const blocks: CodeBlock[] = []
  let open: CodeFence | null = null
  // Tag protection must keep ambiguous nested code visible to the HTML guard.
  const context: ProseContext | null =
    mode === 'inline' ? { paragraphDepth: null, listDepth: null, listIndent: 0 } : null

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
        if (
          (!context || column < open.contentColumn + 4) &&
          FENCE_CLOSING.exec(code)?.[1].startsWith(open.run)
        ) {
          const isAligned = open.nested ? column === open.column : column <= 3
          open.closesCleanly = isAligned && !open.hasOutdentedLine && /^ *[`~]+ *$/.test(code)
          open.end = nextLineStart
          open = null
        }
        return
      }
      open.end = lineStart
    }
    open = readFenceOpening(content, line, lineStart, context)
    if (open) {
      blocks.push(open)
      if (context) {
        context.paragraphDepth = null
        context.listDepth = open.contentColumn ? open.quoteDepth : null
        context.listIndent = open.contentColumn
      }
    } else if (context && trackProse(context, line)) {
      blocks.push({ start: lineStart, end: nextLineStart })
    }
  })
  return blocks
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
    let index = content.indexOf('`', start)
    while (index !== -1 && index < end) {
      const spanEnd = scanner.findSpanEnd(index)
      // The rich-mode check reads inline code line by line, so a wrapped span stays visible.
      if (spanEnd !== null && !/[\r\n]/.test(content.slice(index, spanEnd))) {
        maskRange(index, spanEnd)
      }
      index = content.indexOf('`', spanEnd ?? skipMarkdownBacktickRun(content, index))
    }
  }
  let proseStart = 0
  for (const fence of inlineOnly ? [] : scanCodeBlocks(content)) {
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
    scanCodeBlocks(content).some(
      ({ nested, start, end }) => nested && content.slice(start, end).search(tag) !== -1
    )
  )
}
