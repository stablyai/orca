import { markdownPlainText } from '../../markdown/markdown-plain-text'

/** A chat's last message as its row's one muted line: links keep their label, code ticks and fence
 *  tags, emphasis, heading and list marks drop, and table rows go, so the line reads as plain words. */
export function botChatPreviewText(markdown: string): string {
  // The saved reply is already one line, so fences must be read inline, not line by line.
  const prose = markdown
    .split('\n')
    .filter((line) => !/^\s*\|/.test(line))
    .join('\n')
  return markdownPlainText(prose)
}
