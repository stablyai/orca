import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField,
  normalizePromptField
} from '../../agent-status/contracts/agent-status-field-normalization'
import { orchestrationMailNotice } from '../journal/agent-session-message-source'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import {
  latestStructuredAgentSessionPrompt,
  latestStructuredAgentSessionUserItem
} from './structured-agent-session-latest-request'
import type { AgentSessionPromptPreview } from '../lifecycle/records/agent-mail-preview'

/** Use the same root row for both fields. A pasted banner has no mail record. */
export function structuredPromptPreview(
  items: readonly AgentJournalRenderItem[]
): AgentSessionPromptPreview {
  const item = latestStructuredAgentSessionUserItem(items)
  if (!item || item.body.kind !== 'message') {
    return { latestPrompt: '' }
  }
  const latestPrompt = normalizePromptField(latestStructuredAgentSessionPrompt([item]))
  const { from, blocks } = item.body
  const notice = orchestrationMailNotice(from)
  const message = notice?.messages[0]
  if (!from || !notice || !message || !message.from || !latestPrompt) {
    return { latestPrompt }
  }
  const sender = from.senders.find((entry) => entry.party.address === message.from)
  const name = normalizeOptionalField(sender?.name, AGENT_STATUS_MAX_FIELD_LENGTH)
  const address = normalizeOptionalField(message.from, AGENT_STATUS_MAX_FIELD_LENGTH)
  if (!address) {
    return { latestPrompt }
  }
  const range = message.content?.subject
  const text =
    blocks[0]?.type === 'text' &&
    blocks.every((block, index) => index === 0 || block.type === 'image-ref')
      ? blocks[0].text
      : ''
  const subject =
    range &&
    Number.isSafeInteger(range[0]) &&
    Number.isSafeInteger(range[1]) &&
    range[0] >= 0 &&
    range[0] < range[1] &&
    range[1] <= text.length
      ? normalizeOptionalField(text.slice(range[0], range[1]), AGENT_STATUS_MAX_FIELD_LENGTH)
      : undefined
  return {
    latestPrompt,
    mailPreview: {
      address,
      count: notice.messages.length,
      ...(name ? { name } : {}),
      ...(subject ? { subject } : {})
    }
  }
}
