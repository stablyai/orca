import { markdownPlainLine } from '../../markdown/markdown-plain-line'

/** A chat's last message as its row's one muted line: links keep their label, code ticks, emphasis,
 *  heading and list marks drop, and table rows go, so the line reads as plain words. */
export function botChatPreviewText(markdown: string): string {
  return markdown
    .split('\n')
    .filter((line) => !/^\s*\|/.test(line))
    .map(markdownPlainLine)
    .join(' ')
    .replace(/`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
