export function attachmentTextSegments(text: string): string[] {
  const segments: string[] = []
  let line = ''
  let columns = 0
  for (const character of text) {
    // Wrap only when more text follows, so a full row keeps its own newline.
    if (columns === 256 && character !== '\n') {
      segments.push(line)
      line = ''
      columns = 0
    }
    line += character
    columns++
    if (character === '\n') {
      segments.push(line)
      line = ''
      columns = 0
    }
  }
  if (line || !segments.length) {
    segments.push(line)
  }
  return segments
}
