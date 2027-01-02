import { createMarkdownFenceTracker } from '../markdown-fence-scanner'

/** The writer adds a blank line before some nested numbered lists; leave it out, except in code, where the source has none. */
export function createTightListMatcher(
  source: string
): (markdown: string, betweenSourceLinesOnly?: boolean) => string {
  const tightNumbers = new Set<string>()
  const tightLines = new Set<string>()
  for (const match of source.matchAll(/(?<=\S[ \t]*\n)[ \t]+(\d+)[.)][ \t]/g)) {
    tightNumbers.add(match[1])
    const lines = linesAround(source, match.index, match.index)
    // Changing the kind of list around a quote can turn the steps below it into text, so that needs the reparse.
    if (!lines.startsWith('>')) {
      tightLines.add(lines)
    }
  }
  if (tightNumbers.size === 0) {
    return (markdown) => markdown
  }
  return (markdown, betweenSourceLinesOnly = false) => {
    const fences = createMarkdownFenceTracker()
    let fenceIndent = ''
    return markdown.replace(
      /^([ \t]*)(?:\n(?=[ \t]+(\d+)\. )|(?=```|~~~).*)/gm,
      (text, indent: string, number: string | undefined, offset: number) => {
        if (number === undefined) {
          // The serializer closes a fence at its opening's indentation.
          if (!fences.insideFence || indent === fenceIndent) {
            fences.consumeRange(text, indent.length, text.length)
            fenceIndent = indent
          }
          return text
        }
        return !fences.insideFence &&
          tightNumbers.has(number) &&
          (!betweenSourceLinesOnly ||
            tightLines.has(linesAround(markdown, offset, offset + text.length)))
          ? ''
          : text
      }
    )
  }
}

/** The line that ends at `end` and the line that starts at `start`, alike when a step is only renumbered or indented. */
function linesAround(text: string, end: number, start: number): string {
  const lineEnd = text.indexOf('\n', start)
  const lines =
    text.slice(end < 2 ? 0 : text.lastIndexOf('\n', end - 2) + 1, end) +
    text.slice(start, lineEnd === -1 ? undefined : lineEnd)
  return lines.replace(
    /^( *)(\d+(\. ))?(.*\n)\1( *)/,
    (_, _indent, number = '', mark = '', step: string, gap: string) =>
      `${mark}${step}${gap.length - number.length} `
  )
}
