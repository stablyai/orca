// Capped plain-text preview of an item's Markdown description for summary list hover cards.
import { markdownPlainLine } from '../markdown/markdown-plain-line'
import { clipAtWord } from '../text/surrogate-safe-text-slice'

export type BotItemDescriptionFields = {
  description: string | null
  /** Capped plain-text preview of `description` on desktop summary list reads (where `description` is null). */
  descriptionSnippet?: string | null
}

export const BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT = 240
const DESCRIPTION_SNIPPET_SCAN_LIMIT = BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT * 2

export function botItemDescriptionSnippet(text: string): string {
  const parts: string[] = []
  let length = 0
  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed || /^(`{3,}|~{3,})/.test(trimmed)) {
      continue
    }
    const plain = markdownPlainLine(trimmed.slice(0, DESCRIPTION_SNIPPET_SCAN_LIMIT))
    if (!plain) {
      continue
    }
    parts.push(plain)
    length += plain.length + 1
    if (length > BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT) {
      break
    }
  }
  return parts.length > 0 ? clipAtWord(parts.join(' '), BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT) : ''
}
