// Display projection for Antigravity assistant rows that echoed orchestration mail or task notices.
import { BOT_QUIET_MARKER } from '../../../bot-quiet-result'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { antigravityMailEchoDisplayText } from './antigravity-mail-echo-display-text'
import { antigravityAssistantMessageText } from './antigravity-orca-context-prefix'
import { antigravityRunawayEcho } from './antigravity-runaway-echo'
import { SYSTEM_MESSAGE_OPEN } from './antigravity-task-notice-parser'
import { unwrapAntigravityTaskNoticeEcho } from './antigravity-task-notice-unwrap'
export function antigravityAssistantEchoDisplayText(
  item: AgentJournalRenderItem
): string | null | undefined {
  if (!item.itemId.startsWith('legacy:antigravity:')) {
    return undefined
  }
  const { body } = item
  const first =
    body.kind === 'message' && body.role === 'assistant' && body.blocks.length === 1
      ? body.blocks[0]
      : undefined
  if (first?.type !== 'text' || first.presentation !== undefined) {
    return undefined
  }
  if (antigravityRunawayEcho(first.text)) {
    return antigravityAssistantMessageText(item) === null ? undefined : BOT_QUIET_MARKER
  }
  const hasMail = first.text.includes('<USER_REQUEST>')
  const hasTaskNotice = first.text.includes(SYSTEM_MESSAGE_OPEN)
  if (!hasMail && !hasTaskNotice) {
    return undefined
  }
  if (hasMail) {
    const mail = antigravityMailEchoDisplayText(
      item,
      hasTaskNotice ? unwrapAntigravityTaskNoticeEcho : undefined
    )
    if (mail !== undefined) {
      return mail
    }
  }
  const text = hasTaskNotice ? antigravityAssistantMessageText(item) : null
  return text === null ? undefined : unwrapAntigravityTaskNoticeEcho(text)
}
