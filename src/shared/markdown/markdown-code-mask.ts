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
  afterBlank: boolean
}

function trackProse(context: ProseContext, line: string): void {
  const { depth, rest } = splitBlockquotePrefix(line)
  if (!rest.trim()) {
    context.paragraphDepth = null
    context.afterBlank = true
    return
  }
  const indent = measureIndent(rest)
  if (HEADING_OR_BREAK_LINE.test(rest)) {
    context.listDepth = null
    context.paragraphDepth = null
  } else if (/^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/.test(rest)) {
    context.listDepth = depth
    context.paragraphDepth = null
  } else if (depth !== context.listDepth || (context.afterBlank && indent < 2)) {
    context.listDepth = null
    if (indent < 4) {
      context.paragraphDepth = depth
    }
  }
  context.afterBlank = false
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
  if (isIndented && !listMarker && context?.paragraphDepth === quoteDepth) {
    return null
  }
  return {
    start,
    end: content.length,
    run,
    nested: containers !== '' || isIndented,
    quoteDepth,
    column,
    // Without its own marker, an indented fence may sit in an item whose content starts at column 2.
    contentColumn: listMarker ? column : isIndented ? 2 : 0,
    hasOutdentedLine: false,
    closesCleanly: false
  }
}

/** One ordered scan, so the closer of a nested fence never reads as the opener of another. */
export function scanCodeFences(
  content: string,
  mode: 'protect-tags' | 'inline' = 'protect-tags'
): CodeFence[] {
  const fences: CodeFence[] = []
  let open: CodeFence | null = null
  // Tag protection must keep ambiguous nested code visible to the HTML guard.
  const context: ProseContext | null =
    mode === 'inline' ? { paragraphDepth: null, listDepth: null, afterBlank: false } : null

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
    open = readFenceOpening(content, line, lineStart, context)
    if (open) {
      fences.push(open)
      if (context) {
        context.paragraphDepth = null
        context.listDepth = open.contentColumn ? open.quoteDepth : null
        context.afterBlank = true
      }
    } else if (context) {
      trackProse(context, line)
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
