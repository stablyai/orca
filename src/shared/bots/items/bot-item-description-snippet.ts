// Capped plain-text preview of an item's Markdown description for summary list hover cards.
import { isGitHubCalloutMarker } from '../../markdown/github-callout-marker-line'
import { createMarkdownFenceTracker } from '../../markdown/markdown-fence-scanner'
import { markdownPlainLine } from '../../markdown/markdown-plain-line'
import { clipAtWord } from '../../text/surrogate-safe-text-slice'

export type BotItemDescriptionFields = {
  description: string | null
  /** Capped plain-text preview of `description` on desktop summary list reads (where `description` is null). */
  descriptionSnippet?: string | null
}

const BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT = 240

export function botItemDescriptionSnippet(text: string): string {
  const parts: string[] = []
  let length = 0
  const lines = text.split(/\r?\n/)
  for (const [index, rawLine] of lines.entries()) {
    const trimmed = rawLine.trim()
    // A fresh tracker asks only whether this line is a delimiter: ```x``` is inline code.
    if (!trimmed || createMarkdownFenceTracker().consume(trimmed)) {
      continue
    }
    // An alert draws its marker as a title, so it is not one of the words.
    if (isGitHubCalloutMarker(lines, index)) {
      continue
    }
    // Strip Markdown links and emphasis before clipping so long URLs never leak raw link syntax.
    const plain = markdownPlainLine(trimmed)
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
