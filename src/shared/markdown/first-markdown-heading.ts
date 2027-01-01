import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from './markdown-fence-scanner'

const HEADING = /^ {0,3}#{1,6}[ \t]+(\S.*)/

/** The text of the first `#` heading outside fenced code. */
export function firstMarkdownHeading(markdown: string): string | undefined {
  const fence = createMarkdownFenceTracker()
  let start = 0
  while (start < markdown.length) {
    const end = findMarkdownLineEnd(markdown, start)
    if (!fence.consumeRange(markdown, start, end) && !fence.insideFence) {
      const heading = HEADING.exec(markdown.slice(start, end))?.[1]
      if (heading) {
        return heading
      }
    }
    start = skipMarkdownLineBreak(markdown, end)
  }
  return undefined
}
