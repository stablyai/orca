const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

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
  let remainingNewLines = 0
  for (const row of rows) {
    const hunk = HUNK_HEADER_RE.exec(row)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[3])
      remainingNewLines = hunk[4] === undefined ? 1 : Number(hunk[4])
    } else if (oldLine === null || row.startsWith('\\')) {
      continue
    } else if (row.startsWith('+')) {
      newLine++
      remainingNewLines--
    } else if (row.startsWith('-')) {
      oldLine++
    } else if (remainingNewLines > 0) {
      if (newLine === line) {
        return oldLine
      }
      oldLine++
      newLine++
      remainingNewLines--
    }
  }
  return undefined
}
