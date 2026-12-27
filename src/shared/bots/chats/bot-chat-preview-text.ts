import { markdownPlainText } from '../../markdown/markdown-plain-text'

/** A chat's last message as its row's one muted line: links keep their label, code ticks, fence
 *  tags, emphasis, heading, list and table marks drop, so the line reads as plain words. */
export function botChatPreviewText(markdown: string): string {
  return markdownPlainText(markdown)
}
