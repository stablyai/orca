import { createMarkdownFenceTracker } from './markdown-fence-scanner'

// A lower level is a section such as `## Context`, which does not name the document.
const HEADING = /^ {0,3}#[ \t]+(?=\S)/
// The fence tracker reads no list markers: `- ```sh`, closed by an indented line.
const LISTED_FENCE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+(?:\[[ xX]\][ \t]+)?(?=`{3}|~{3})/

/** The document's title: its first level-1 `#` heading outside fenced code. */
export function markdownFirstHeading(markdown: string): string | undefined {
  const fences = createMarkdownFenceTracker()
  let itemIndent = 0
  return markdown
    .split(/\r?\n/)
    .find((line) => {
      let start = Math.min(itemIndent, line.search(/\S|$/))
      if (!fences.insideFence) {
        start = itemIndent = LISTED_FENCE.exec(line)?.[0].length ?? 0
      }
      return !fences.consume(line.slice(start)) && !fences.insideFence && HEADING.test(line)
    })
    ?.replace(HEADING, '')
}
