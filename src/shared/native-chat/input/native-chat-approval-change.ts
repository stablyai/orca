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
  /** The first changed lines. */
  lines: NativeChatApprovalChangeLine[]
  /** Null where the detail holds only a piece of text and what stands around it could change them. */
  counts: { added: number; removed: number } | null
}

/** The description says no more than the file row above the change. */
export function repeatsApprovalChangeFile(
  description: string,
  change: NativeChatApprovalChange | null
): boolean {
  const said = description.trim()
  const path = change?.path
  return path === said || Boolean(path?.endsWith(`/${said}`) || path?.endsWith(`\\${said}`))
}

const HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/
/** No old lines, or none left: a new, replaced or emptied file reads the same. */
const WHOLE_FILE = /^@@ (?:-0,0 |-\S+ \+0,0 @@)/
const EDIT_LABEL = /^(?:update|edit) (.+)$/
/** Agents that name no kind write the path alone; these words mean it is no plain edit. */
const OTHER_LABEL = /^(?:add|create|write|delete|remove|move|rename) | -> /
const PREVIEW_LINES = 12

/** The text begins on an unchanged line, or on one that another line replaces: the same lines change
 *  whatever stands before it in the file. */
function settledEdge(body: readonly string[]): boolean {
  const unchanged = body.findIndex((line) => line.startsWith(' '))
  const run = unchanged === -1 ? body : body.slice(0, unchanged)
  const gone = new Set(run.filter((line) => line.startsWith('-')).map((line) => line.slice(1)))
  const come = run.filter((line) => line.startsWith('+')).map((line) => line.slice(1))
  return (
    run.length === 0 || (gone.size > 0 && come.length > 0 && !come.some((line) => gone.has(line)))
  )
}

/** The people deciding read this, so anything but one plain edit of one existing file gives null and
 *  the card shows the detail itself. */
export function readNativeChatApprovalChange(detail: string): NativeChatApprovalChange | null {
  const all = detail.split('\n')
  const first = all.findIndex((line) => HUNK.test(line))
  if (first === -1) {
    return null
  }
  const labels = all.slice(0, first).filter((line) => line !== '')
  const [label] = labels
  const edited = label === undefined ? undefined : EDIT_LABEL.exec(label)?.[1]
  if (labels.length > 1 || (label !== undefined && OTHER_LABEL.test(edited ?? label))) {
    return null
  }
  const change: NativeChatApprovalChange = {
    path: edited ?? label ?? null,
    lines: [],
    counts: null
  }
  const body: string[] = []
  let startsRegion = false
  for (let row = first; row < all.length; row += 1) {
    const line = all[row]!
    // The note that a side ends without a line break is no context between two changes.
    if (line.startsWith('\\ ')) {
      continue
    }
    if (/^[-+ ]/.test(line)) {
      body.push(line)
    }
    if (line.startsWith('+') || line.startsWith('-')) {
      const kind = line.startsWith('+') ? 'add' : 'del'
      if (change.lines.length < PREVIEW_LINES) {
        change.lines.push({ kind, text: line.slice(1), startsRegion, row })
      }
      startsRegion = false
    } else if (WHOLE_FILE.test(line) && edited === undefined) {
      return null
    } else if (HUNK.test(line) || line.startsWith(' ') || line === '') {
      startsRegion = change.lines.length > 0
    } else {
      return null
    }
  }
  if (change.lines.length === 0) {
    return null
  }
  // Codex's `update` has the file's whole lines; others may send only a piece of its text.
  if (label?.startsWith('update ') || (settledEdge(body) && settledEdge(body.toReversed()))) {
    change.counts = {
      added: body.filter((line) => line.startsWith('+')).length,
      removed: body.filter((line) => line.startsWith('-')).length
    }
  }
  return change
}
