import { createMarkdownFenceTracker } from './markdown-fence-scanner'

const HEADING = /^ {0,3}#{1,6}[ \t]+(?=\S)/

/** The text of the first `#` heading outside fenced code. */
export function markdownFirstHeading(markdown: string): string | undefined {
  const fences = createMarkdownFenceTracker()
  return markdown
    .split(/\r?\n/)
    .find((line) => !fences.consume(line) && !fences.insideFence && HEADING.test(line))
    ?.replace(HEADING, '')
}
