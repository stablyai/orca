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

function measureIndent(text: string, column = 0): number {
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
  paragraph: { depth: number; minIndent: number } | null
  // List columns are relative to their quote. Leaving a quote resumes the enclosing item.
  lists: number[][]
}

function listIndentAt(context: ProseContext, depth: number, column: number): number {
  // A fence may immediately follow a quoted list paragraph without repeating the quote marker.
  const activeDepth = Math.max(depth, context.paragraph?.depth ?? 0)
  return context.lists[activeDepth]?.findLast((indent) => indent <= column) ?? 0
}

function resumeList({ lists }: ProseContext, depth: number, column: number): number {
  if (lists.length > depth + 1) {
    lists.length = depth + 1
  }
  const indents = (lists[depth] ??= [])
  while ((indents.at(-1) ?? 0) > column) {
    indents.pop()
  }
  return indents.at(-1) ?? 0
}

const LIST_ITEM = /^( *(?:[*+-]|\d{1,9}[.)]))([ \t]+|$)/

// A single line may start several items, e.g. "- - text".
function trackListItem(
  context: ProseContext,
  depth: number,
  body: string,
  item: RegExpExecArray | null
): boolean {
  let column = 0
  let minIndent = 0
  while (item) {
    const markerEnd = column + item[1].length
    column = measureIndent(item[2], markerEnd)
    body = body.slice(item[0].length)
    // With more than four spaces, only one belongs to the marker. The rest starts code.
    const code = column > markerEnd + 4
    context.lists[depth].push(code || !body ? markerEnd + 1 : column)
    if (code || !body) {
      context.paragraph = null
      return code
    }
    // Marked does not accept a lazy outdent after a four-column marker gap.
    if (column === markerEnd + 4) {
      minIndent = column
    }
    item = LIST_ITEM.exec(body)
  }
  // Test the remaining body once. Rechecking every suffix of a long marker run is quadratic.
  context.paragraph = HEADING_OR_BREAK_LINE.test(body) ? null : { depth, minIndent }
  return false
}

// Each > can stay in a parent item, outdent from it, or start on the marker line (- > ~~~).
function trackQuoteParents(context: ProseContext, line: string, depth: number): void {
  let start = 0
  for (let level = 0; level < depth; level++) {
    const quote = line.indexOf('>', start)
    const prefix = line.slice(start, quote + 1)
    const indent = measureIndent(prefix)
    const item = LIST_ITEM.exec(prefix)
    if (item || (context.lists[level]?.at(-1) ?? 0) > indent) {
      resumeList(context, level, indent)
      if (item) {
        trackListItem(context, level, prefix, item)
      }
    }
    start = quote + 1
    if (line[start] === ' ' || line[start] === '\t') {
      start++
    }
  }
}

// Four columns start a code block only at a block boundary, relative to the enclosing item.
function trackProse(context: ProseContext, line: string): boolean {
  const { depth, rest } = splitBlockquotePrefix(line)
  trackQuoteParents(context, line, depth)
  // An outdented paragraph immediately after a nested quote can still belong to its list.
  const leftQuote = context.lists.length > depth + 1
  if (leftQuote) {
    context.lists.length = depth + 1
  }
  if (!rest.trim()) {
    context.paragraph = null
    return false
  }
  const indent = measureIndent(rest)
  // A shallower quote can continue the paragraph without another > marker.
  const continues =
    context.paragraph !== null &&
    depth <= context.paragraph.depth &&
    indent >= context.paragraph.minIndent
  const marker = LIST_ITEM.exec(rest)
  const itemIndent =
    (continues || leftQuote) && !marker
      ? (context.lists[depth]?.at(-1) ?? 0)
      : resumeList(context, depth, indent)
  if (!continues && indent >= itemIndent + 4) {
    return true
  }
  const block = rest.slice(Math.min(itemIndent, indent))
  if (HEADING_OR_BREAK_LINE.test(block) || (continues && /^ {0,3}=+[ \t]*$/.test(block))) {
    resumeList(context, depth, indent)
    context.paragraph = null
  } else if (marker && indent < itemIndent + 4) {
    return trackListItem(context, depth, rest, marker)
  } else {
    context.paragraph = { depth, minIndent: 0 }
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
  const prefixIndent = (containers + indent).replace(/^.*> ?/, '').replace(/[^ \t]/g, ' ')
  const column = measureIndent(prefixIndent)
  // The last marker includes one separator. A wider gap can make even a fence literal code.
  if (
    context &&
    listMarker &&
    column > measureIndent(prefixIndent.slice(0, -indent.length - 1)) + 4
  ) {
    return null
  }
  const isIndented = column > 3
  const quoteDepth = containers.split('>').length - 1
  if (context) {
    trackQuoteParents(context, line, quoteDepth)
  }
  // Four spaces continue prose, but may start a fence relative to a list item's indent.
  const itemIndent = context ? listIndentAt(context, quoteDepth, column) : 0
  if (context && isIndented && !listMarker && column >= itemIndent + 4) {
    return null
  }
  // The HTML guard keeps its conservative two-column list estimate. Decoration scans
  // know the current item's content column, including multi-digit ordered markers.
  const continuation = context ? itemIndent : isIndented ? 2 : 0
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
  const context: ProseContext | null = mode === 'inline' ? { paragraph: null, lists: [] } : null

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
        context.paragraph = null
        if (resumeList(context, open.quoteDepth, open.contentColumn) < open.contentColumn) {
          context.lists[open.quoteDepth].push(open.contentColumn)
        }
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
