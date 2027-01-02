import { isGitHubCalloutMarker } from './github-callout-marker-line'
import {
  BLOCK_LINE_START,
  stripBlockPrefix,
  stripTrailingHeadingHashes,
  THEMATIC_BREAK
} from './markdown-block-prefix'
import { appendFoldedFences } from './markdown-folded-fences'
import { createHtmlBlockTracker } from './markdown-html-block'
import { INDENTED_CODE } from './markdown-code-span-scanner'
import {
  createMarkdownFenceTracker,
  getMarkdownFenceRanges,
  skipMarkdownLineBreak
} from './markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from './markdown-indented-code-cursor'
import { findHtmlCommentEnd } from './markdown-plain-delimiters'
import { normalizeRefLabel, stripInlineMarkdown } from './markdown-plain-inline'
import {
  appendProse,
  findTableRows,
  findUnescapedPipes,
  isTableDelimiter,
  splitTableCells,
  type BlockLine
} from './markdown-plain-tables'

export { isTableDelimiter, splitTableCells }

const SETEXT_UNDERLINE = /^(?:=+|-+)$/
const LINK_REF_DEF =
  /^\[([^\]]+)\]:\s*(?:<[^>\s]+>|https?:\/\/\S+|mailto:\S+|(?:\.{1,2}\/|\/|#)\S*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/i
const BARE_FENCE_OPENER = /^[ ]{0,3}(?:`{3,}|~{3,})[ \t]*(?:[a-z0-9_+.#-]+[ \t]*)?$/i
const EMPTY_LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])$/

/** Convert Markdown prose (multiline or whitespace-flattened) to a single-line plain preview in O(n) time.
 *  `isWholeSource` says the text kept its line breaks and its end, so a `##` or an unclosed mark inside a
 *  line is text, not a flattened heading, fence or table or a cut-off link. */
export function markdownPlainText(
  markdown: string,
  { isWholeSource = false }: { isWholeSource?: boolean } = {}
): string {
  if (!markdown) {
    return ''
  }
  const blocks = collectBlockLines(markdown, isWholeSource)
  const tableRows = findTableRows(blocks)
  const refDefs = new Set<string>()
  for (let i = 0; i < blocks.length; i += 1) {
    const match = !blocks[i].isCode && !tableRows.has(i) ? LINK_REF_DEF.exec(blocks[i].text) : null
    if (match) {
      const label = normalizeRefLabel(match[1])
      if (label) {
        refDefs.add(label)
      }
    }
  }
  const parts: string[] = []
  let paragraph: string[] = []
  let canSetext = false
  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      parts.push(stripInlineMarkdown(paragraph.join('\n'), refDefs, 0, isWholeSource))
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
      parts.push(line.isCode ? line.text : formatTableRow(line, refDefs, isWholeSource))
    } else if (BLOCK_LINE_START.test(line.text)) {
      flushParagraph()
      const { text, isHeading } = stripBlockPrefix(line.text, isWholeSource)
      if (text && isHeading) {
        parts.push(stripInlineMarkdown(stripTrailingHeadingHashes(text), refDefs, 0, isWholeSource))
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

function collectBlockLines(markdown: string, isWholeSource: boolean): BlockLine[] {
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
    if (isWholeSource) {
      blocks.push({ text: EMPTY_LIST_ITEM.test(unquoted) ? '' : unquoted, isCode: false })
    } else if (rawLines.length === 1 && unquoted.includes('~~~')) {
      appendFoldedFences(blocks, unquoted)
    } else {
      appendProse(blocks, unquoted)
    }
  }
  return blocks
}

function formatTableRow(
  line: BlockLine,
  refDefs: ReadonlySet<string>,
  isWholeSource: boolean
): string {
  const pipes = (line.pipes ??= findUnescapedPipes(line.text))
  return isTableDelimiter(line.text, pipes)
    ? ''
    : splitTableCells(line.text, pipes)
        .map((c) => stripInlineMarkdown(c.replace(/\\\|/g, '|'), refDefs, 0, isWholeSource))
        .join(' ')
}
