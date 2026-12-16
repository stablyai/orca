// Display projection for Antigravity assistant rows that echoed incoming turns, orchestration mail or task notices.
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { antigravityMailEchoDisplayText } from './antigravity-mail-echo-display-text'
import { antigravityAssistantMessageText } from './antigravity-orca-context-prefix'
import { cutAntigravityRequestEchoes } from './antigravity-request-echo-cut'
import { SYSTEM_MESSAGE_OPEN, REQUEST_OPEN } from './antigravity-task-notice-parser'
import { unwrapAntigravityTaskNoticeEcho } from './antigravity-task-notice-unwrap'

function unwrapTaskNoticesAfterCut(
  text: string,
  cut: string | undefined
): string | null | undefined {
  const notice = text.includes(SYSTEM_MESSAGE_OPEN)
    ? unwrapAntigravityTaskNoticeEcho(text)
    : undefined
  return notice !== undefined || cut === undefined ? notice : cut || null
}

/** Raw-text form for hook previews and AI vault snippets: cuts echoed turns, then unwraps task notices. */
export function unwrapAntigravityAssistantEchoText(text: string): string | null | undefined {
  const cut = text.includes(REQUEST_OPEN) ? cutAntigravityRequestEchoes(text) : undefined
  return unwrapTaskNoticesAfterCut(cut ?? text, cut)
}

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
  const hasRequest = first.text.includes(REQUEST_OPEN)
  if (!hasRequest && !first.text.includes(SYSTEM_MESSAGE_OPEN)) {
    return undefined
  }
  const raw = antigravityAssistantMessageText(item)
  if (raw === null) {
    return undefined
  }
  const cut = hasRequest ? cutAntigravityRequestEchoes(raw) : undefined
  const text = cut ?? raw
  if (text.includes(REQUEST_OPEN)) {
    const mail = antigravityMailEchoDisplayText(
      text,
      text.includes(SYSTEM_MESSAGE_OPEN) ? unwrapAntigravityTaskNoticeEcho : undefined
    )
    if (mail !== undefined) {
      return mail
    }
  }
  return unwrapTaskNoticesAfterCut(text, cut)
}
