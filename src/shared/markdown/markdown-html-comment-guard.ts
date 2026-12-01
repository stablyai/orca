const COMMENT_OPEN = '<!--'
/** Below this, unclosed openers in a block cost nothing worth guarding; ordinary text keeps its parse. */
const MAX_UNCLOSED_OPENERS = 64

/** The markdown parser rescans to a block's end from every unclosed `<!--`, which is quadratic in a
 *  block of many; past a few dozen in one block, those openers parse as the text they show. */
export function boundUnclosedHtmlComments(markdown: string): string {
  if (markdown.split(COMMENT_OPEN, MAX_UNCLOSED_OPENERS + 2).length <= MAX_UNCLOSED_OPENERS + 1) {
    return markdown
  }
  return markdown
    .split(/(\n[ \t]*\n)/)
    .map((block) => {
      const open = block.indexOf(COMMENT_OPEN, Math.max(0, block.lastIndexOf('-->')))
      const tail = open === -1 ? '' : block.slice(open)
      return tail.split(COMMENT_OPEN).length - 1 > MAX_UNCLOSED_OPENERS
        ? block.slice(0, open) + tail.replaceAll(COMMENT_OPEN, '&lt;!--')
        : block
    })
    .join('')
}
