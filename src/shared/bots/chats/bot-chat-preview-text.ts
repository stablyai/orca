import { stripInlineMarkdown } from '../../markdown/markdown-plain-inline'
import { markdownPlainText } from '../../markdown/markdown-plain-text'

/** A chat's last message as its row's one muted line: links keep their label, code ticks, fence
 *  tags, emphasis, heading, list and table marks drop, so the line reads as plain words. */
export function botChatPreviewText(markdown: string): string {
  return markdownPlainText(markdown)
}

// Preserve markup-only posts like --- and &nbsp; after a name without showing hidden comments.
export function botRowMessagePreview(text: string): string {
  return markdownPlainText(text) || stripInlineMarkdown(text.replaceAll('&', '&amp;')).trim()
}
