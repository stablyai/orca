import { isCommandToolName } from '../tools/native-chat-tool-activity'

export function isCommandApprovalTool(name: string): boolean {
  return isCommandToolName(name) || name.trim().toLowerCase() === 'shellexec'
}

type NativeChatApprovalChangeLine = {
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
  /** Every changed line. */
  lines: NativeChatApprovalChangeLine[]
  /** The change's green and red lines. */
  added: number
  removed: number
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

/** The people deciding read this, so anything but one plain edit of one existing file gives null and
 *  the card shows the detail itself. */
export function readNativeChatApprovalChange(
  detail: string,
  approval?: { toolName?: string; isCommand?: boolean }
): NativeChatApprovalChange | null {
  if (
    approval?.isCommand ??
    (approval?.toolName !== undefined && isCommandApprovalTool(approval.toolName))
  ) {
    return null
  }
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
    added: 0,
    removed: 0
  }
  let startsRegion = false
  for (let row = first; row < all.length; row += 1) {
    const line = all[row]!
    // The note that a side ends without a line break is no context between two changes.
    if (line.startsWith('\\ ')) {
      continue
    }
    if (line.startsWith('+') || line.startsWith('-')) {
      const kind = line.startsWith('+') ? 'add' : 'del'
      change[kind === 'add' ? 'added' : 'removed'] += 1
      change.lines.push({ kind, text: line.slice(1), startsRegion, row })
      startsRegion = false
    } else if (WHOLE_FILE.test(line) && edited === undefined) {
      return null
    } else if (HUNK.test(line) || line.startsWith(' ') || line === '') {
      startsRegion = change.lines.length > 0
    } else {
      return null
    }
  }
  return change.lines.length > 0 ? change : null
}
