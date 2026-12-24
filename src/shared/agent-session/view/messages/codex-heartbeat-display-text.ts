import { parseAgentJournalItemKey } from '../../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'

const HEARTBEAT = '<heartbeat>'
const AUTOMATION_ID = '<automation_id>'
const MESSAGE_END = '</message>'
const HEARTBEAT_END = '</heartbeat>'

// Imported Codex runs can use a tagged decision or put it on its own line without closing tags.
const HEARTBEAT_HEADER =
  /^(?:<heartbeat>\s*)?<automation_id>[ \t]*[\w.:-]{1,128}(?:<\/automation_id>\s*|\s+)(?:<decision>\s*(NOTIFY|DONT_NOTIFY)\s*<\/decision>|(NOTIFY|DONT_NOTIFY)(?=\s|<message>|$))/

export function isCodexJournalItemId(itemId: string): boolean {
  const identity = parseAgentJournalItemKey(itemId)
  return (
    identity?.provider === 'codex' ||
    (identity?.provider === 'legacy' && identity.agent === 'codex') ||
    (identity?.provider === 'orca' &&
      (identity.clientMessageId.startsWith('codex-item:') ||
        identity.clientMessageId.startsWith('codex-history-item:')))
  )
}

export function trimBlankLines(value: string): string {
  const start = value.replace(/^(?:[ \t]*\r?\n)+/, '')
  let end = start.length
  let scan = end
  while (scan > 0) {
    const ch = start.charCodeAt(scan - 1)
    if (ch === 32 || ch === 9) {
      scan -= 1
    } else if (ch === 10) {
      scan -= 1
      if (scan > 0 && start.charCodeAt(scan - 1) === 13) {
        scan -= 1
      }
      end = scan
    } else {
      break
    }
  }
  return start.slice(0, end)
}

/** Returns replacement text for a root Codex heartbeat envelope, null to suppress it, or undefined when unchanged. */
export function codexHeartbeatDisplayText(item: AgentJournalRenderItem): string | null | undefined {
  const { body } = item
  if (
    body.kind !== 'message' ||
    body.role !== 'assistant' ||
    body.blocks.length !== 1 ||
    !isRootAgentJournalItem(item)
  ) {
    return undefined
  }
  const [first] = body.blocks
  if (first?.type !== 'text' || first.presentation !== undefined) {
    return undefined
  }
  const trimmed = first.text.replace(/^(?:[ \t]*\r?\n)* {0,3}/, '')
  const envelope = trimmed.startsWith(HEARTBEAT) || trimmed.startsWith(AUTOMATION_ID)
  if (!envelope || !isCodexJournalItemId(item.itemId)) {
    return undefined
  }

  const header = HEARTBEAT_HEADER.exec(trimmed)
  if (!header) {
    return undefined
  }

  const tail = trimmed.slice(header[0].length)
  const messageTag = /^\s*<message>/.exec(tail)
  const content = messageTag ? tail.slice(messageTag[0].length) : tail
  const footer = messageTag && content.includes(MESSAGE_END) ? MESSAGE_END : HEARTBEAT_END
  const end = content.indexOf(footer)
  const message = end === -1 ? content : content.slice(0, end)
  const trailing =
    end === -1 ? '' : content.slice(end + footer.length).replace(/^\s*<\/heartbeat>/, '')
  const decision = header[1] ?? header[2]
  return (
    [decision === 'NOTIFY' ? message : '', trailing]
      .map(trimBlankLines)
      .filter((part) => part.trim().length > 0)
      .join('\n\n') || null
  )
}
