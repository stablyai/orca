// Capped plain-text preview of an item's Markdown description for summary list hover cards.
import { createMarkdownFenceTracker } from '../../markdown/markdown-fence-scanner'
import { markdownPlainLine } from '../../markdown/markdown-plain-line'
import { fencedLines } from '../../native-chat/input/composer/native-chat-markdown-lines'
import { parseNativeChatVisualDirectiveLine } from '../../native-chat/visuals/native-chat-visual-directive'
import { clipAtWord } from '../../text/surrogate-safe-text-slice'

export type BotItemDescriptionFields = {
  description: string | null
  /** Capped plain-text preview of `description` on desktop summary list reads (where `description` is null). */
  descriptionSnippet?: string | null
}

export const BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT = 240

export function botItemDescriptionSnippet(text: string): string {
  const parts: string[] = []
  let length = 0
  const normalized = text.replace(/\r(?=\n|$)/g, '')
  for (const { line, block } of fencedLines(normalized)) {
    const trimmed = line.text.trim()
    // A fresh tracker asks only whether this line is a delimiter: ```x``` is inline code.
    if (!trimmed || createMarkdownFenceTracker().consume(trimmed)) {
      continue
    }
    const visual = !block ? parseNativeChatVisualDirectiveLine(line.text) : null
    // Strip Markdown links and emphasis before clipping so long URLs never leak raw link syntax.
    const plain = visual ? (visual.title ?? visual.file) : markdownPlainLine(trimmed)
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
