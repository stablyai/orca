export type NativeChatApprovalChangeLine = {
  kind: 'add' | 'del'
  text: string
  startsRegion: boolean
  /** Its line in the detail. */
  row: number
}

/** One file's change as an approval's detail writes it. */
export type NativeChatApprovalChange = {
  /** Null when the approval's title already names the file. */
  path: string | null
  /** The edit replaces every match in the file, not one. */
  everyMatch: boolean
  /** The first changed lines. */
  lines: NativeChatApprovalChangeLine[]
  added: number
  removed: number
  /** The detail was cut, so the counts are not the whole change's. */
  cut: boolean
}

const HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/
const LABEL = /^(?:(?:update|edit|write) )?(.+?)( \(every match\))?$/
const CUT = /^\[Orca: output truncated/
const PREVIEW_LINES = 12

/** The people deciding read this, so anything but one plainly written change gives null and the
 *  card shows the detail itself. */
export function readNativeChatApprovalChange(detail: string): NativeChatApprovalChange | null {
  const all = detail.split('\n')
  const first = all.findIndex((line) => HUNK.test(line))
  if (first === -1) {
    return null
  }
  const labels = all.slice(0, first).filter((line) => line !== '')
  const label = labels.length === 1 ? LABEL.exec(labels[0]!) : null
  if (labels.length > 1 || (labels.length === 1 && !label)) {
    return null
  }
  const change: NativeChatApprovalChange = {
    path: label?.[1] ?? null,
    everyMatch: label?.[2] !== undefined,
    lines: [],
    added: 0,
    removed: 0,
    cut: false
  }
  let startsRegion = false
  for (const [index, line] of all.slice(first).entries()) {
    if (CUT.test(line)) {
      change.cut = true
      break
    }
    if (line.startsWith('+') || line.startsWith('-')) {
      const kind = line.startsWith('+') ? 'add' : 'del'
      change[kind === 'add' ? 'added' : 'removed'] += 1
      if (change.lines.length < PREVIEW_LINES) {
        change.lines.push({ kind, text: line.slice(1), startsRegion, row: first + index })
      }
      startsRegion = false
    } else if (HUNK.test(line) || line.startsWith(' ') || line.startsWith('\\') || line === '') {
      startsRegion = change.lines.length > 0
    } else {
      return null
    }
  }
  return change.lines.length > 0 ? change : null
}
