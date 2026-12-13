/** Replaces each `<!-- -->` with a space, as an HTML parser would skip it; an unclosed one runs to the end. */
// Why indexOf, not a lazy regex: many unclosed `<!--` would rescan the rest of the page each time.
export function stripHtmlComments(text: string): string {
  const kept: string[] = []
  let from = 0
  let open = text.indexOf('<!--')
  while (open !== -1) {
    kept.push(text.slice(from, open), ' ')
    const close = text.indexOf('-->', open + 4)
    if (close === -1) {
      return kept.join('')
    }
    from = close + 3
    open = text.indexOf('<!--', from)
  }
  kept.push(text.slice(from))
  return kept.join('')
}
