export function attachmentTextSegments(text: string): string[] {
  const segments: string[] = []
  let start = 0, end = 0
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
