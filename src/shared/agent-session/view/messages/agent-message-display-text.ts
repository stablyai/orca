import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import {
  fallbackOrchestrationMailDisplayText,
  orchestrationMailContentDisplayText,
  orchestrationMailDisplayText,
  singleMailTextBlock
} from './orchestration-mail-display-text'
import type { NativeChatBlock } from '../../../native-chat/native-chat-types'
import { nativeChatProseToMarkdown } from '../../../native-chat/transcript/row-content/native-chat-prose'
import { orcaDispatchTaskBodyOffset } from '../../../orchestration/workers/orca-dispatch-status-prompt'

const taskBodies = new WeakMap<readonly NativeChatBlock[], string | undefined>()
const mailBodies = new WeakMap<
  readonly NativeChatBlock[],
  { key: string; text: string | undefined }
>()

/** Display only: providers, queue editors and context readers retain the original input. */
export function agentMessageDisplayText(
  blocks: readonly NativeChatBlock[],
  from?: AgentMessageSource,
  shortened = false
): string | undefined {
  if (from?.orchestration?.message === 'mail-notice') {
    const mail = from.orchestration.messages
    const rawText = singleMailTextBlock(blocks)
    if (rawText === undefined) {
      return undefined
    }
    const key = JSON.stringify([
      mail.map(({ messageId, from: sender, content }) => [messageId, sender, content]),
      shortened
    ])
    const cached = mailBodies.get(blocks)
    if (cached?.key === key) {
      return cached.text
    }
    const text =
      mail.length === 0
        ? fallbackOrchestrationMailDisplayText(rawText, shortened)
        : foldedMailDisplayText(rawText, mail, from.senders, shortened)
    mailBodies.set(blocks, { key, text })
    return text
  }
  if (from?.orchestration?.message !== 'task') {
    return undefined
  }
  if (taskBodies.has(blocks)) {
    return taskBodies.get(blocks)
  }
  if (blocks.some((block) => block.type !== 'text' && block.type !== 'image-ref')) {
    taskBodies.set(blocks, undefined)
    return undefined
  }
  const texts = blocks.filter((block) => block.type === 'text')
  const text = texts.length === 1 ? texts[0].text : undefined
  const offset = text === undefined ? undefined : orcaDispatchTaskBodyOffset(text)
  const body = offset === undefined ? undefined : text?.slice(offset)
  taskBodies.set(blocks, body)
  return body
}

/** One card carrying several messages shows each as its own card would, oldest first; a shortened
 *  card ends at the first message it cut. */
function foldedMailDisplayText(
  text: string,
  mail: readonly OrchestrationMailMessage[],
  senders: AgentMessageSource['senders'],
  shortened: boolean
): string | undefined {
  if (mail.length === 1) {
    return orchestrationMailDisplayText(text, mail[0], shortened)
  }
  // Several senders on one card: each message says whose it is.
  const named = new Set(mail.map((member) => member.from)).size > 1
  const label = (address: string) =>
    senders.find((sender) => sender.party.address === address)?.name ?? address
  const parts: string[] = []
  for (const member of mail) {
    const body = orchestrationMailContentDisplayText(text, member, false)
    const part = body === undefined || !named ? body : `**${label(member.from)}**\n\n${body}`
    if (part === undefined) {
      if (!shortened) {
        return fallbackOrchestrationMailDisplayText(text, false)
      }
      parts.push(
        parts.length === 0
          ? (orchestrationMailContentDisplayText(text, member, true) ??
              fallbackOrchestrationMailDisplayText(text, true) ??
              '…')
          : '…'
      )
      break
    }
    parts.push(part)
  }
  return parts.join('\n\n---\n\n')
}

export function agentMessageTranscriptText(
  blocks: NativeChatBlock[],
  from?: AgentMessageSource,
  shortened = false
): string {
  return agentMessageDisplayText(blocks, from, shortened) ?? nativeChatProseToMarkdown(blocks)
}
