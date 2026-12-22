const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

// GitLab matches a diff note on both coordinates, so an unchanged line needs its old number too.
export function getGitLabContextLineOldNumber(
  diff: string | undefined,
  line: number
): number | undefined {
  const rows = diff?.split('\n') ?? []
  if (rows.at(-1) === '') {
    rows.pop()
  }
  let oldLine: number | null = null
  let newLine = 0
  for (const row of rows) {
    const hunk = HUNK_HEADER_RE.exec(row)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
    } else if (oldLine === null || row.startsWith('\\')) {
      continue
    } else if (row.startsWith('+')) {
      newLine++
    } else if (row.startsWith('-')) {
      oldLine++
    } else {
      if (newLine === line) {
        return oldLine
      }
      oldLine++
      newLine++
    }
  }
  return undefined
}

/** New-side lines GitLab can anchor a diff note to: added and context rows inside a hunk. */
export function getGitLabCommentableNewLines(diff: string | undefined): number[] {
  const lines: number[] = []
  let newLine: number | null = null
  for (const row of diff?.split('\n') ?? []) {
    const hunk = HUNK_HEADER_RE.exec(row)
    if (hunk) {
      newLine = Number(hunk[2])
    } else if (newLine === null || row.startsWith('\\') || row.startsWith('-')) {
      continue
    } else if (row.startsWith('+') || row.startsWith(' ')) {
      lines.push(newLine)
      newLine++
    }
  }
  return lines
}

/** GitLab diff notes anchor to one line; a range would silently post on its last line only. */
export function getGitLabSingleCommentLine(target: {
  lineNumber: number
  startLine?: number
}): number | null {
  return target.startLine === undefined || target.startLine === target.lineNumber
    ? target.lineNumber
    : null
}
