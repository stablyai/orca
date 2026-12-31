/** Where a script's commands sit between the separators outside quotes. */
export function shellSegmentRanges(script: string): { start: number; end: number }[] {
  const segments: { start: number; end: number }[] = []
  let start = 0
  let quote: string | null = null
  for (let index = 0; index < script.length; index++) {
    const char = script[index]
    if (quote !== null) {
      if (char === '\\' && quote === '"') {
        index++
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    // Comments run to the line end so apostrophes or separators inside them cannot skew splitting.
    if (char === '#' && (index === 0 || /[\s;&|(]/u.test(script[index - 1]!))) {
      const lineEnd = script.indexOf('\n', index + 1)
      if (lineEnd === -1) {
        break
      }
      index = lineEnd - 1
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
    }
    if (char === '\\') {
      // A `#` right after an escape is still inside its word.
      index += script[index + 2] === '#' ? 2 : 1
      continue
    }
    const pair = script.slice(index, index + 2)
    // Keep redirects such as `2>&1` and `&>>log` with the command they belong to.
    if (pair === '>|' || pair === '>&' || pair === '<&' || pair === '&>') {
      index++
      continue
    }
    if (char === '&' || char === ';' || char === '|' || char === '\n') {
      segments.push({ start, end: index })
      if (pair === '&&' || pair === '||' || pair === '|&') {
        index++
      }
      start = index + 1
    }
  }
  segments.push({ start, end: script.length })
  return segments
}

/** A script split at command separators that sit outside quotes. */
export function shellSegments(script: string): string[] {
  return shellSegmentRanges(script).map(({ start, end }) => script.slice(start, end))
}
