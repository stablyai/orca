import { markdownPreviewText } from '../markdown/markdown-plain-line'

/** A chat's last message as its row's one muted line, using the shared Markdown preview helper. */
export function botChatPreviewText(markdown: string): string {
  return markdownPreviewText(markdown)
}
