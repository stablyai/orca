// Capped plain-text preview of an item's Markdown description for summary list hover cards.
import { markdownPlainText } from '../../markdown/markdown-plain-text'
import { clipAtWord } from '../../text/surrogate-safe-text-slice'

export type BotItemDescriptionFields = {
  description: string | null
  /** Capped plain-text preview of `description` on desktop summary list reads (where `description` is null). */
  descriptionSnippet?: string | null
}

const BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT = 240

// Usually more than a preview needs, so most long descriptions are not read whole.
const BOT_ITEM_DESCRIPTION_FIRST_SCAN_LENGTH = 1_024

export function botItemDescriptionSnippet(text: string): string {
  let scanLength = BOT_ITEM_DESCRIPTION_FIRST_SCAN_LENGTH
  while (true) {
    // Stop at a line's end: a link cut in half would show its address.
    const scanEnd = text.indexOf('\n', scanLength)
    const scanned = scanEnd === -1 ? text : text.slice(0, scanEnd)
    const isInsideComment = scanned.lastIndexOf('<!--') > scanned.lastIndexOf('-->')
    const plain = markdownPlainText(scanned, { isWholeSource: true })
    // The last line can be a table header cut off from its delimiter row, so the preview must end before it.
    const lastLineLength = scanEnd - text.lastIndexOf('\n', scanEnd - 1)
    if (
      scanEnd === -1 ||
      (!isInsideComment && plain.length > BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT + lastLineLength)
    ) {
      return clipAtWord(plain, BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT)
    }
    scanLength = 2 * scanEnd
  }
}
