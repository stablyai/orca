// Display projection for Antigravity assistant rows that echoed orchestration mail or task notices.
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { withoutAntigravityInventedUserTurn } from './antigravity-invented-user-turn'
import { antigravityMailEchoDisplayText } from './antigravity-mail-echo-display-text'
import { antigravityAssistantMessageText } from './antigravity-orca-context-prefix'
import { SYSTEM_MESSAGE_OPEN } from './antigravity-task-notice-parser'
import { unwrapAntigravityTaskNoticeEcho } from './antigravity-task-notice-unwrap'
export function antigravityAssistantEchoDisplayText(
  item: AgentJournalRenderItem
): string | null | undefined {
  if (!item.itemId.startsWith('legacy:antigravity:')) {
    return undefined
  }
  const { body } = item
  if (body.kind !== 'message' || body.role !== 'assistant' || body.blocks.length !== 1) {
    return undefined
  }
  const [first] = body.blocks
  if (first?.type !== 'text' || first.presentation !== undefined) {
    return undefined
  }
  const reply = withoutAntigravityInventedUserTurn(first.text)
  if (reply === first.text) {
    return echoDisplayText(item, reply)
  }
  // The echo unwrappers read the item, so they get the reply without the invented user turn.
  const echo = echoDisplayText(
    { ...item, body: { ...body, blocks: [{ ...first, text: reply }] } },
    reply
  )
  return echo !== undefined ? echo : reply || null
}

function echoDisplayText(item: AgentJournalRenderItem, reply: string): string | null | undefined {
  const hasMail = reply.includes('<USER_REQUEST>')
  const hasTaskNotice = reply.includes(SYSTEM_MESSAGE_OPEN)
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
