import { createMarkdownFenceTracker } from './markdown-fence-scanner'

// Not where the next `**` closes it, as in `**> 5 minutes**`: that is bold text.
const MARK = /^((?: {0,3}>)*[ \t]{0,3})\*\*(?!>(?:(?!\*\*).)*[^\s>/]\*\*(?:$|[\s.,:;!?)]))(?=>)/

/**
 * `**>` opens a quote that Telegram shows folded; everywhere else it is a normal quote. Takes the marks
 * off, one line for one line.
 */
export function openFoldedQuotes(markdown: string): string {
  if (!markdown.includes('**>')) {
    return markdown
  }
  const fences = createMarkdownFenceTracker()
  return markdown
    .split('\n')
    .map((line) => (fences.consume(line) || fences.insideFence ? line : line.replace(MARK, '$1')))
    .join('\n')
}
