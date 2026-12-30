const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

export type GitLabCommentAnchor = {
  newLine: number
  oldLine: number
  added: boolean
  text: string
}

function* diffLines(diff: string | undefined): Generator<GitLabCommentAnchor> {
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
    } else if (row.startsWith('-')) {
      oldLine++
    } else {
      const added = row.startsWith('+')
      yield { newLine, oldLine, added, text: row.slice(1) }
      newLine++
      if (!added) {
        oldLine++
      }
    }
  }
}

// GitLab matches a diff note on both coordinates, so an unchanged line needs its old number too.
export function getGitLabContextLineOldNumber(
  diff: string | undefined,
  line: number
): number | undefined {
  for (const row of diffLines(diff)) {
    if (row.newLine === line) {
      return row.added ? undefined : row.oldLine
    }
  }
  return undefined
}

export function gitLabCommentAnchor(diff: string | undefined, line: number) {
  const rows = [...diffLines(diff)]
  const target = rows.find((row) => row.newLine === line)
  if (target?.text.trim() && !rows.some((row) => row !== target && row.text === target.text)) {
    return target
  }
  return undefined
}

export function movedGitLabCommentLine(
  diff: string | undefined,
  anchor: GitLabCommentAnchor
): number | undefined {
  // The patch can omit identical text elsewhere. Stay at the same position in the base file.
  const matches = [...diffLines(diff)].filter((row) => row.text === anchor.text)
  const row = matches[0]
  return matches.length === 1 && row?.oldLine === anchor.oldLine && row.added === anchor.added
    ? row.newLine
    : undefined
}
