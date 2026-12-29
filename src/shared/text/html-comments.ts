/** Replaces each `<!-- -->` with a space, as an HTML parser would skip it; an unclosed one runs to the end. */
// Why indexOf, not a lazy regex: many unclosed `<!--` would rescan the rest of the page each time.
export function stripHtmlComments(text: string): string {
  const kept: string[] = []
  let from = 0
  let open = text.indexOf('<!--')
  while (open !== -1) {
    kept.push(text.slice(from, open), ' ')
    const after = open + 4
    // `<!-->`, `<!--->` and `--!>` are parse errors but still close the comment.
    if (text[after] === '>') {
      from = after + 1
    } else if (text[after] === '-' && text[after + 1] === '>') {
      from = after + 2
    } else {
      let close = -1
      for (let dash = text.indexOf('--', after); dash !== -1; dash = text.indexOf('--', dash + 1)) {
        if (text[dash + 2] === '>') {
          close = dash + 3
          break
        }
        if (text[dash + 2] === '!' && text[dash + 3] === '>') {
          close = dash + 4
          break
        }
      }
      if (close === -1) {
        return kept.join('')
      }
      from = close
    }
    open = text.indexOf('<!--', from)
  }
  kept.push(text.slice(from))
  return kept.join('')
}
