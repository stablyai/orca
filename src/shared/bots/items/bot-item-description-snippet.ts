// Capped plain-text preview of an item's Markdown description for summary list hover cards.
import { markdownPlainText } from '../../markdown/markdown-plain-text'
import { clipAtWord } from '../../text/surrogate-safe-text-slice'

export type BotItemDescriptionFields = {
  description: string | null
  /** Capped plain-text preview of `description` on desktop summary list reads (where `description` is null). */
  descriptionSnippet?: string | null
}

const BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT = 240

// Far more than a preview needs, so most long descriptions are not read whole.
const BOT_ITEM_DESCRIPTION_SCAN_LENGTH = 4_096

export function botItemDescriptionSnippet(text: string): string {
  // Stop at a line's end: a link cut in half would show its address.
  const scanEnd = text.indexOf('\n', BOT_ITEM_DESCRIPTION_SCAN_LENGTH)
  let plain = markdownPlainText(scanEnd === -1 ? text : text.slice(0, scanEnd), {
    isWholeSource: true
  })
  if (scanEnd !== -1 && plain.length <= BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT) {
    plain = markdownPlainText(text, { isWholeSource: true })
  }
  return clipAtWord(plain, BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT)
}
