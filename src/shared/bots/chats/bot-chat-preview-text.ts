import { TAG_OUTSIDE_CODE } from '../../connectors/slack-mention-tokens'
import { transformWithPlainSlackMentions } from '../../connectors/slack-message-markup'
import { stripInlineMarkdown } from '../../markdown/markdown-plain-inline'
import { markdownPlainText } from '../../markdown/markdown-plain-text'

// The saved message is cut at a length, which can fall inside a tag.
const CUT_TAG = /<[@#!][\w:.%^-]*(?:\|[^<>|]*)?$/

/** A chat's last message as its row's one muted line: links keep their label, code ticks, fence
 *  tags, emphasis, heading, list and table marks drop, so the line reads as plain words. */
export function botChatPreviewText(markdown: string): string {
  return transformWithPlainSlackMentions(
    markdown.replace(CUT_TAG, ''),
    markdownPlainText,
    TAG_OUTSIDE_CODE
  )
}

// Preserve markup-only posts like --- and &nbsp; after a name without showing hidden comments.
export function botRowMessagePreview(text: string): string {
  return botChatPreviewText(text) || stripInlineMarkdown(text.replaceAll('&', '&amp;')).trim()
}
