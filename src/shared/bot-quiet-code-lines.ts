import {
  HEADING_OR_BREAK_LINE,
  HTML_BLOCK_TAG,
  indentWidth,
  interruptsParagraph,
  listItemPrefix,
  markdownScanStart,
  splitBlockquotePrefix
} from './markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from './markdown/markdown-fence-scanner'
import { createHtmlBlockTracker } from './markdown/markdown-html-block'

const CLOSING_FENCE = /^(`{3,}|~{3,})[ \t]*$/
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/

const CHAT_HTML_START = /^<(?:!--|\?|![a-z]|(?:pre|script|style|textarea)(?=[ \t>]|$))/i
// Chat treats meta like other standalone tags, even though marked lists it as a block tag.
const BLOCK_TAG = new RegExp(`^</?(?!meta\\b)(?:${HTML_BLOCK_TAG})(?:[ \\t>]|/>|$)`, 'i')

// A standalone tag can start a block outside a paragraph. Only a quoted
// attribute value may contain an angle bracket inside the tag.
const TAG_ATTRIBUTE = /[ \t]+[a-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/
  .source
const STANDALONE_TAG = new RegExp(
  String.raw`^<(?:/[a-z][a-z0-9-]*[ \t]*|[a-z][a-z0-9-]*(?:${TAG_ATTRIBUTE})*[ \t]*/?)>[ \t]*$`,
  'i'
)

function opensChatHtml(line: string, inParagraph: boolean): boolean {
  return (
    line.startsWith('<') &&
    (line.startsWith('<![CDATA[') ||
      CHAT_HTML_START.test(line) ||
      BLOCK_TAG.test(line) ||
      (!inParagraph && STANDALONE_TAG.test(line)))
  )
}

function interruptsChatParagraph(content: string): boolean {
  return content.startsWith('<') ? opensChatHtml(content, true) : interruptsParagraph(content)
}

/** Reads a message line by line and knows which lines chat draws as code. */
class ChatCodeLineReader {
  private canIndentCode = true
  private quoteDepth = 0
  private quoteColumn = 0
  /** Whether a setext underline would turn the open paragraph into a heading. */
  private canBeTitle = false
  private html = createHtmlBlockTracker('chat')
  private fences = createMarkdownFenceTracker()
  /** Text columns of the open list items; a line left of one ends it, and a fence inside it. */
  private readonly itemColumns: number[] = []

  /** Whether the next line is code. */
  isCode(text: string): boolean {
    if (this.html.insideBlock || (this.fences.insideFence && this.quoteDepth > 0)) {
      const { depth, rest } = splitBlockquotePrefix(text.trimStart())
      if (!this.leavesContainer(text, depth, rest)) {
        this.continueBlock(text, depth, rest)
        return false
      }
      this.closeBlock()
    }
    if (!text.trim()) {
      this.canIndentCode = true
      return false
    }
    return this.isCodeWithWords(text)
  }

  private itemColumn(): number {
    return this.itemColumns.at(-1) ?? 0
  }

  /** A block cannot outlive its containing quote or list item. */
  private leavesContainer(text: string, depth: number, rest: string): boolean {
    return (
      depth < this.quoteDepth ||
      (text.trim() !== '' && indentWidth(text) < this.itemColumn()) ||
      (rest.trim() !== '' && indentWidth(rest) < this.quoteColumn)
    )
  }

  private closeBlock(): void {
    this.quoteColumn = 0
    this.quoteDepth = 0
    this.html = createHtmlBlockTracker('chat')
    this.fences = createMarkdownFenceTracker()
    this.canIndentCode = true
  }

  /** Inside a block, blank lines do not start indented code in comments or raw elements. */
  private continueBlock(text: string, depth: number, rest: string): void {
    if (this.fences.insideFence) {
      this.canIndentCode =
        depth === this.quoteDepth &&
        indentWidth(rest) < this.quoteColumn + 4 &&
        this.closeFence(rest.trimStart())
    } else {
      this.html.consume(depth === this.quoteDepth ? rest : text, false)
      this.canIndentCode = !this.html.insideBlock
    }
  }

  private isCodeWithWords(text: string): boolean {
    let indent = indentWidth(text)
    let content = text.trimStart()
    const itemPrefix = listItemPrefix(text)
    // Only an ordered list starting at 1 interrupts ordinary prose. Later numbers can still
    // start items at a list or blockquote boundary.
    const inContainer = indent < this.itemColumn() || this.quoteDepth > 0
    const continuation =
      !this.canIndentCode &&
      !this.fences.insideFence &&
      !(itemPrefix && inContainer) &&
      !interruptsChatParagraph(content)
    if (!continuation) {
      this.endItemsRightOf(indent)
    }
    const item =
      !continuation && !this.fences.insideFence && indent < this.itemColumn() + 4
        ? itemPrefix
        : undefined
    if (item) {
      indent = item.indent
      this.itemColumns.push(item.column)
      content = text.slice(item.length)
    }
    const codeIndent = indent >= this.itemColumn() + 4
    const isCode = this.fences.insideFence || (codeIndent && this.canIndentCode)
    if (item && (codeIndent || !content)) {
      this.canIndentCode = true
    } else if (!codeIndent) {
      this.readContent(content, indent, continuation, item ? 'item' : itemPrefix ? 'ordinal' : null)
    }
    return isCode
  }

  private endItemsRightOf(indent: number): void {
    while (this.itemColumns.length > 0 && indent < this.itemColumns.at(-1)!) {
      this.itemColumns.pop()
      this.canIndentCode ||= this.fences.insideFence && this.itemColumns.length === 0
      this.quoteDepth = 0
      this.quoteColumn = 0
      this.canBeTitle = false
      this.fences = createMarkdownFenceTracker()
    }
  }

  /** Chat accepts trailing tabs but rejects mixed backtick and tilde runs. */
  private closeFence(line: string): boolean {
    return this.fences.consume(CLOSING_FENCE.exec(line)?.[1] ?? '')
  }

  private readContent(
    content: string,
    indent: number,
    continuation: boolean,
    list: 'item' | 'ordinal' | null
  ): void {
    if (this.fences.insideFence) {
      this.canIndentCode = this.closeFence(content)
      return
    }
    const { depth, rest } = splitBlockquotePrefix(content)
    // A quoted paragraph can continue even though its prefix interrupted the outer one.
    const titleOpen = this.canBeTitle && !this.canIndentCode && list !== 'item'
    const offset = indentWidth(rest) - (depth === this.quoteDepth ? this.quoteColumn : 0)
    const sameItem = depth === this.quoteDepth && offset >= 0
    const inParagraph = sameItem && (continuation || titleOpen)
    if (offset >= 4) {
      this.canIndentCode ||= depth > this.quoteDepth
      return
    }
    const quotedItem =
      depth && (!inParagraph || interruptsChatParagraph(rest.trimStart()))
        ? listItemPrefix(rest)
        : undefined
    const body = quotedItem ? rest.slice(quotedItem.length) : rest.trimStart()
    const underline =
      titleOpen &&
      sameItem &&
      indent >= this.itemColumn() &&
      SETEXT_UNDERLINE.test(body) &&
      !quotedItem
    // An outdented continuation keeps its paragraph but cannot be its underline.
    const lazyQuote =
      !quotedItem &&
      list !== 'item' &&
      !this.canIndentCode &&
      depth <= this.quoteDepth &&
      !sameItem &&
      !interruptsChatParagraph(rest.trimStart())
    if (!continuation && !lazyQuote) {
      this.quoteDepth = depth
      this.quoteColumn = quotedItem?.column ?? (sameItem ? this.quoteColumn : 0)
      this.canBeTitle = !interruptsChatParagraph(body)
    } else if (list === 'ordinal') {
      // A later ordinal stays in the paragraph but prevents a setext heading.
      this.canBeTitle = false
    }
    if (this.fences.consume(body)) {
      this.canBeTitle = false
      this.canIndentCode = false
    } else if (this.html.consume(body, opensChatHtml(body, !quotedItem && inParagraph))) {
      this.canBeTitle = false
      this.canIndentCode = !this.html.insideBlock
    } else {
      this.canIndentCode =
        (depth > 0 && !rest.trim()) || underline || HEADING_OR_BREAK_LINE.test(body)
    }
  }
}

/** Return the end of the last code line in a run of potential markers. A marker inside code can
 *  precede a real one outside it. Scan the prefix once, even for a long stack of indented markers. */
export function lastCodeEnd(message: string, first: number, limit: number): number {
  const last = message.lastIndexOf('\n', limit - 1) + 1
  const lastIndent = indentWidth(message.slice(last, limit))
  if (first === last && lastIndent < 4 && !message.includes('```') && !message.includes('~~~')) {
    return 0
  }
  const reader = new ChatCodeLineReader()
  let codeEnd = 0
  for (let pos = markdownScanStart(message, first); pos < limit;) {
    const end = findMarkdownLineEnd(message, pos)
    const text = message.slice(pos, end)
    if (reader.isCode(text) && pos >= first) {
      codeEnd = pos + text.trimEnd().length
    }
    pos = skipMarkdownLineBreak(message, end)
  }
  return codeEnd
}
