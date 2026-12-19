// Splits very long Markdown into pieces that each render as Markdown on their own, so a chat can
// show the first piece and add the rest a piece at a time instead of rendering it all at once.

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const MATH_FENCE = /^ {0,3}\$\$\s*$/
const TABLE_ROW = /^ {0,3}\|/

/** Whether a piece may start at this line: not inside a code or math block, not a continuation
 *  (indented or blank), and not splitting a table's rows. */
function startsBlock(line: string, previous: string | undefined, inBlock: boolean): boolean {
  return (
    !inBlock &&
    line.length > 0 &&
    !/^\s/.test(line) &&
    !(TABLE_ROW.test(line) && previous !== undefined && TABLE_ROW.test(previous))
  )
}

/** Pieces of `markdown`, in order, each at least `size` characters where the text allows (the last
 *  may be shorter, and a piece grows past `size` until it can end); joined they are `markdown`. */
export function splitLongMarkdown(markdown: string, size: number): string[] {
  const pieces: string[] = []
  let start = 0
  let offset = 0
  let fence: string | null = null
  let inMath = false
  let previous: string | undefined
  for (const line of markdown.split('\n')) {
    const fenceMarker = FENCE.exec(line)?.[1]
    const inBlock = fence !== null || inMath
    if (offset - start >= size && startsBlock(line, previous, inBlock)) {
      pieces.push(markdown.slice(start, offset))
      start = offset
    }
    if (fence !== null) {
      if (fenceMarker && fenceMarker[0] === fence[0] && fenceMarker.length >= fence.length) {
        fence = null
      }
    } else if (fenceMarker) {
      fence = fenceMarker
    } else if (MATH_FENCE.test(line)) {
      inMath = !inMath
    }
    previous = line
    offset += line.length + 1
  }
  const rest = markdown.slice(start)
  if (rest.length > 0 || pieces.length === 0) {
    pieces.push(rest)
  }
  return pieces
}
