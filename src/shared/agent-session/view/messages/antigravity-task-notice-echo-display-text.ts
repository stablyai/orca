// Display projection for Antigravity assistant rows (imported steps or live ACP items) that echoed
// an orchestration mail envelope or an internal `<SYSTEM_MESSAGE>` background-task notice.

import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { antigravityMailEchoDisplayText } from './antigravity-mail-echo-display-text'
import { antigravityAssistantMessageText } from './antigravity-orca-context-prefix'
import { SYSTEM_MESSAGE_OPEN } from './antigravity-task-notice-parser'
import { unwrapAntigravityTaskNoticeEcho } from './antigravity-task-notice-unwrap'

export { unwrapAntigravityTaskNoticeEcho }

function plainAssistantBlockText(item: AgentJournalRenderItem): string | undefined {
  if (!item.itemId.startsWith('legacy:antigravity:')) {
    return undefined
  }
  const first =
    item.body.kind === 'message' && item.body.role === 'assistant' && item.body.blocks.length === 1
      ? item.body.blocks[0]
      : undefined
  return first?.type === 'text' && first.presentation === undefined ? first.text : undefined
}

/** Display projection for Antigravity assistant rows echoing a background-task `<SYSTEM_MESSAGE>`. */
export function antigravityTaskNoticeEchoDisplayText(
  item: AgentJournalRenderItem
): string | null | undefined {
  const raw = plainAssistantBlockText(item)
  if (raw === undefined || !raw.includes(SYSTEM_MESSAGE_OPEN)) {
    return undefined
  }
  const text = antigravityAssistantMessageText(item)
  return text === null ? undefined : unwrapAntigravityTaskNoticeEcho(text)
}

/** Unified display projection for echoed Antigravity mail envelopes and background-task notices. */
export function antigravityAssistantEchoDisplayText(
  item: AgentJournalRenderItem
): string | null | undefined {
  const raw = plainAssistantBlockText(item)
  if (raw === undefined) {
    return undefined
  }
  const hasMail = raw.includes('<USER_REQUEST>')
  const hasTaskNotice = raw.includes(SYSTEM_MESSAGE_OPEN)
  if (!hasMail && !hasTaskNotice) {
    return undefined
  }
  if (hasMail) {
    const mail = antigravityMailEchoDisplayText(item)
    if (mail !== undefined) {
      if (mail === null) {
        return null
      }
      const cleaned = unwrapAntigravityTaskNoticeEcho(mail)
      return cleaned === undefined ? mail : cleaned
    }
  }
  return hasTaskNotice ? antigravityTaskNoticeEchoDisplayText(item) : undefined
}
