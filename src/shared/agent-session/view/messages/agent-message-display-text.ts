import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import { mailMessageSender, mailSenderKey } from './mail-message-sender'
import { orchestrationMailDisplayText } from './orchestration-mail-display-text'
import type { NativeChatBlock } from '../../../native-chat/native-chat-types'
import { nativeChatProseToMarkdown } from '../../../native-chat/transcript/row-content/native-chat-prose'
import { orcaDispatchTaskBodyOffset } from '../../../orchestration/workers/orca-dispatch-status-prompt'

const taskBodies = new WeakMap<readonly NativeChatBlock[], string | undefined>()
const mailBodies = new WeakMap<
  readonly NativeChatBlock[],
  { key: string; text: string | undefined }
>()

function soleTextBlockText(blocks: readonly NativeChatBlock[]): string | undefined {
  let text: string | undefined
  for (const block of blocks) {
    if (block.type === 'image-ref') {
      continue
    }
    if (block.type !== 'text' || text !== undefined) {
      return undefined
    }
    text = block.text
  }
  return text
}

/** Display only: providers, queue editors and context readers retain the original input. */
export function agentMessageDisplayText(
  blocks: readonly NativeChatBlock[],
  from?: AgentMessageSource,
  shortened = false
): string | undefined {
  if (from?.orchestration?.message === 'mail-notice') {
    const mail = from.orchestration.messages
    const rawText = mail.length === 0 ? undefined : soleTextBlockText(blocks)
    if (rawText === undefined) {
      return undefined
    }
    const key = JSON.stringify([
      mail.map(({ messageId, from: sender, senderIndex, content }) => [
        messageId,
        sender,
        senderIndex,
        content
      ]),
      shortened
    ])
    const cached = mailBodies.get(blocks)
    if (cached?.key === key) {
      return cached.text
    }
    const text = foldedMailDisplayText(rawText, mail, from.senders, shortened)
    mailBodies.set(blocks, { key, text })
    return text
  }
  if (from?.orchestration?.message !== 'task') {
    return undefined
  }
  if (taskBodies.has(blocks)) {
    return taskBodies.get(blocks)
  }
  const text = soleTextBlockText(blocks)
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
  const mailSenders = mail.map((member) => mailMessageSender(senders, member))
  const named =
    new Set(mail.map(({ from }, i) => (mailSenders[i] ? mailSenderKey(mailSenders[i]) : from)))
      .size > 1
  const parts: string[] = []
  for (const [index, member] of mail.entries()) {
    const body = orchestrationMailDisplayText(text, member, false)
    const part =
      body === undefined || !named
        ? body
        : `**${mailSenders[index]?.name ?? member.from}**\n\n${body}`
    if (part === undefined) {
      if (!shortened) {
        return undefined
      }
      parts.push(
        parts.length === 0 ? (orchestrationMailDisplayText(text, member, true) ?? '…') : '…'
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
