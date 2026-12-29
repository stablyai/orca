// GitHub ends a review comment's diff hunk on the line the thread is anchored to, so its tail is the code in question.

const HUNK_TAIL_LINES = 8

/** The hunk's last lines without its @@ header; what the host forwards so phones get the code, not the whole hunk. */
export function tailDiffHunk(hunk: string | null | undefined): string | undefined {
  if (!hunk) {
    return undefined
  }
  const lines = hunk.split('\n').filter((line) => !line.startsWith('@@'))
  return lines.length > 0 ? lines.slice(-HUNK_TAIL_LINES).join('\n') : undefined
}

// Only a hunk ending on the selected deletion can be numbered back from its old-file line.
export function tailOriginalDiffHunk(
  hunk: string | null | undefined,
  end: number,
  start: number
): string | undefined {
  if (!hunk || start < 1 || start > end) {
    return undefined
  }
  const lines = hunk.split(/\r?\n/)
  const header = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(lines.shift() ?? '')
  if (!header) {
    return undefined
  }
  const oldStart = Number(header[1])
  if (oldStart < 1 || oldStart > start || end >= oldStart + Number(header[2] ?? 1)) {
    return undefined
  }
  if (lines.at(-1) === '') {
    lines.pop()
  }
  const body = lines.filter((row) => row !== '\\ No newline at end of file')
  if (!body.at(-1)?.startsWith('-')) {
    return undefined
  }
  let oldLine = oldStart - 1
  for (const row of body) {
    if (row.startsWith('-') || row.startsWith(' ')) {
      oldLine++
    } else if (!row.startsWith('+')) {
      return undefined
    }
  }
  return oldLine === end ? body.slice(-HUNK_TAIL_LINES).join('\n') : undefined
}

export type DiffHunkLine = {
  /** Position in the hunk tail; stable and unique, for list keys. */
  index: number
  number: number | null
  sign: '+' | '-' | ' '
  text: string
}

/**
 * The lines a thread is about (startLine..endLine, or just endLine), numbered back from endLine.
 * Opposite-side changes inside the range show unnumbered; "\ No newline" markers are skipped.
 */
export function threadDiffLines(
  hunkTail: string,
  endLine: number,
  startLine?: number,
  side: 'LEFT' | 'RIGHT' = 'RIGHT',
  removedLinesBeforeStart = 0
): DiffHunkLine[] {
  const first = Math.max(startLine ?? endLine, endLine - HUNK_TAIL_LINES + 1)
  const lines = hunkTail.split('\n')
  const out: DiffHunkLine[] = []
  let number = endLine
  let removedLinesLeft = removedLinesBeforeStart
  for (let index = lines.length - 1; index >= 0; index--) {
    const raw = lines[index]
    if (raw.startsWith('\\')) {
      continue
    }
    if (number < first && (!raw.startsWith('-') || removedLinesLeft-- <= 0)) {
      break
    }
    const sign = raw.startsWith('+') ? '+' : raw.startsWith('-') ? '-' : ' '
    const text = sign === ' ' && !raw.startsWith(' ') ? raw : raw.slice(1)
    if (sign === (side === 'LEFT' ? '+' : '-')) {
      out.unshift({ index, number: null, sign, text })
      continue
    }
    out.unshift({ index, number, sign, text })
    number -= 1
  }
  return out
}
