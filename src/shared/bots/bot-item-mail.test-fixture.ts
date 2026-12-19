import type { AgentMessageSender } from '../agent-session/journal/agent-session-message-source'
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import { BOT_ITEM_MAIL_SENDER } from './bot-item-mail-sender'
import type { BotItemMailWake } from './bot-item-mail-trigger'

type SeededMail = {
  items?: { uid: string; number: number }[]
  wake?: BotItemMailWake
  ownerSourced?: true
  /** Arrived as a pointer, so the row holds no payload. */
  pointer?: true
}

/** An item-mail row as the transcript reads one, each mail's payload in the row's own text. */
export function seededItemMailRow(
  id: string,
  mails: readonly SeededMail[],
  { sender, ...extra }: Partial<NativeChatMessage> & { sender?: Partial<AgentMessageSender> } = {}
): NativeChatMessage {
  let text = 'Item mail'
  const messages = mails.map(({ items = [], wake, ownerSourced, pointer }, index) => {
    const prefix = `${text}\n[Payload: `
    const payload = JSON.stringify({ botItems: items, ...(wake ? { wake } : {}) })
    text = pointer ? text : `${prefix}${payload}]`
    return {
      messageId: `msg_item_${id}_${index}`,
      runId: 'run-1',
      from: BOT_ITEM_MAIL_SENDER,
      ...(ownerSourced ? { ownerSourced } : {}),
      ...(pointer
        ? {}
        : {
            content: {
              subject: [0, 9] as const,
              payload: [prefix.length, prefix.length + payload.length] as const
            }
          })
    }
  })
  return {
    id,
    role: 'user',
    source: 'transcript',
    timestamp: 1_000,
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: BOT_ITEM_MAIL_SENDER, terminalHandle: null, orcaSessionId: null },
          name: null,
          ...sender
        }
      ],
      orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages }
    },
    ...extra
  }
}
