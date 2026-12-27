import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import { createMailSenderLookup, mailSenderKey, sameMailSender } from './mail-message-sender'
import { orchestrationMailDisplayText } from './orchestration-mail-display-text'
import type { NativeChatBlock } from '../../../native-chat/native-chat-types'
import { nativeChatProseToMarkdown } from '../../../native-chat/transcript/row-content/native-chat-prose'
import { orcaDispatchTaskBodyOffset } from '../../../orchestration/workers/orca-dispatch-status-prompt'

type MailBody = {
  single: OrchestrationMailMessage | undefined
  source: WeakRef<AgentMessageSource> | undefined
  shortened: boolean
  text: string | undefined
}

type MailRange = readonly [number, number] | undefined

const taskBodies = new WeakMap<readonly NativeChatBlock[], string | undefined>()
const mailBodies = new WeakMap<readonly NativeChatBlock[], MailBody>()

function sameRange(a: MailRange, b: MailRange): boolean {
  return a === b || (a != null && b != null && a[0] === b[0] && a[1] === b[1])
}

function sameMessage(a: OrchestrationMailMessage, b: OrchestrationMailMessage): boolean {
  if (a === b) {
    return true
  }
  return (
    a.messageId === b.messageId &&
    a.from === b.from &&
    a.senderIndex === b.senderIndex &&
    (a.content === b.content ||
      (a.content != null &&
        b.content != null &&
        sameRange(a.content.subject, b.content.subject) &&
        sameRange(a.content.body, b.content.body) &&
        sameRange(a.content.payload, b.content.payload)))
  )
}

function sameItems<T>(a: readonly T[], b: readonly T[], equal: (x: T, y: T) => boolean): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (!equal(a[i]!, b[i]!)) {
      return false
    }
  }
  return true
}

function matchesMail(
  cached: MailBody,
  from: AgentMessageSource,
  mail: readonly OrchestrationMailMessage[]
): boolean {
  if (cached.single) {
    return mail.length === 1 && sameMessage(cached.single, mail[0]!)
  }
  const previous = cached.source?.deref()
  if (previous === from) {
    return true
  }
  if (previous?.orchestration?.message !== 'mail-notice') {
    return false
  }
  const messages = previous.orchestration.messages
  if (messages === mail && previous.senders === from.senders) {
    return true
  }
  // Full queue publications preserve the blocks but clone unchanged sources.
  if (
    !sameItems(messages, mail, sameMessage) ||
    !sameItems(previous.senders, from.senders, sameMailSender)
  ) {
    return false
  }
  cached.source = new WeakRef(from)
  return true
}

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
    const cached = mailBodies.get(blocks)
    if (cached?.shortened === shortened && matchesMail(cached, from, mail)) {
      return cached.text
    }
    const rawText = mail.length === 0 ? undefined : soleTextBlockText(blocks)
    if (rawText === undefined) {
      return undefined
    }
    const text = foldedMailDisplayText(rawText, mail, from.senders, shortened)
    mailBodies.set(blocks, {
      // Only grouped notices include sender names. Avoid retaining their entire roster.
      single: mail.length === 1 ? mail[0] : undefined,
      source: mail.length === 1 ? undefined : new WeakRef(from),
      shortened,
      text
    })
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
  const mailSenders = mail.map(createMailSenderLookup(senders))
  const first = mailSenders[0]
  const firstKey = first ? mailSenderKey(first) : mail[0]!.from
  const named = mailSenders.some((sender, index) => {
    if (!sender) {
      return mail[index]!.from !== firstKey
    }
    return sender !== first && mailSenderKey(sender) !== firstKey
  })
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
