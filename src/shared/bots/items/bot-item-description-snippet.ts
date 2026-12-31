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
    const plain = markdownPlainText(scanEnd === -1 ? text : text.slice(0, scanEnd), {
      isWholeSource: true
    })
    // Twice the limit keeps a table header that lost its delimiter row at the cut out of the preview.
    if (scanEnd === -1 || plain.length > 2 * BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT) {
      return clipAtWord(plain, BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT)
    }
    scanLength = 2 * scanEnd
  }
}
