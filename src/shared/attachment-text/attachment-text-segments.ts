export function attachmentTextSegments(text: string): string[] {
  const segments: string[] = []
  let start = 0, end = 0
  // Without surrogate pairs, column offsets are UTF-16 indices.
  if (!/[\ud800-\udbff]/.test(text)) {
    do {
      const newline = text.indexOf('\n', start)
      const stop = newline < 0 ? text.length : newline
      while (stop-start > 256) {
        segments.push(text.slice(start,start+256))
        start+=256
      }
      end = newline < 0 ? stop : stop+1
      segments.push(text.slice(start,end))
      start=end
    } while (start<text.length)
    return segments
  }
  let columns = 0
  for (const character of text) {
    // Wrap only when more text follows, so a full row keeps its own newline.
    if (columns === 256 && character !== '\n') {
      segments.push(text.slice(start,end))
      start=end
      columns = 0
    }
    end += character.length
    columns++
    if (character === '\n') {
      segments.push(text.slice(start,end))
      start=end
      columns = 0
    }
  }
  if (start < end || !segments.length) {
    segments.push(text.slice(start))
  }
  return segments
}
