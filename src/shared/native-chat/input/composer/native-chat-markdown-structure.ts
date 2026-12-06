import { htmlOpening, LONE_TAG } from './native-chat-markdown-html'
import { fencedLines, lineAt } from './native-chat-markdown-lines'

/** What the line keys ask about a text's Markdown structure. The desktop answers with the parser;
 *  the phone, which ships no Markdown parser of this kind, with `lineStructure`. */
export type MarkdownStructure = {
  /** The starts of the lines that open a list item. */
  listItemLineStarts(text: string): Set<number>
  /** Whether the line at `start` belongs to an HTML block, where Markdown is only HTML text. */
  inHtmlBlock(text: string, start: number): boolean
  /** Whether the line at `start` begins inside a code span that an earlier line opens. */
  inCodeSpan(text: string, start: number): boolean
  /** The text's code, HTML, headings and rules as the parser reads them, which a new or moved item
   *  or quote line must not change; left out where no parser reads them. */
  literalText?(text: string): string
  /** The starts of the lines the parser reads in a table or a code block, inside any containers;
   *  left out where no parser reads them. */
  blockLines?(text: string, type: 'table' | 'code'): Set<number>
}

// Quote and list markers that may stand before the HTML opening a container's text.
const CONTAINER_MARKERS = /^(?:[ \t]*(?:>|[-*+]|\d{1,9}[.)])[ \t]?)+/

/** Line-by-line answers that never claim less structure than is there: any HTML opening above
 *  and any backtick earlier in the paragraph count, so a doubtful line keeps its plain newline. */
export const lineStructure: MarkdownStructure = {
  listItemLineStarts(text) {
    const starts = new Set<number>()
    for (const { line, item } of fencedLines(text)) {
      if (item) {
        starts.add(line.start)
      }
    }
    return starts
  },
  inHtmlBlock(text, start) {
    return text
      .slice(0, lineAt(text, start).end)
      .split('\n')
      .some((line) => {
        const content = line.replace(CONTAINER_MARKERS, '')
        // A lone tag opens HTML only at a block's start, which a line at a time cannot tell.
        return htmlOpening(content) !== undefined || LONE_TAG.test(content)
      })
  },
  inCodeSpan(text, start) {
    const paragraph = text.lastIndexOf('\n\n', start - 1)
    return text.slice(paragraph === -1 ? 0 : paragraph, start).includes('`')
  }
}
