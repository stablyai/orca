import type { JSONContent, NodeConfig } from '@tiptap/core'
import {
  botClientMentionToken,
  botMentionToken,
  splitBotMentions
} from '../../../../bots/turns/bot-mention-context'

export const BOT_MENTION_NODE = 'nativeChatBotMention'

export function botMentionText(attrs: Readonly<Record<string, unknown>> | undefined): string {
  const chatId = typeof attrs?.chatId === 'string' && attrs.chatId ? attrs.chatId : undefined
  const server = typeof attrs?.server === 'string' && attrs.server ? attrs.server : undefined
  const bot = { id: String(attrs?.id), name: String(attrs?.name) }
  if (typeof attrs?.client === 'string' && attrs.client) {
    return botClientMentionToken(bot, attrs.client)
  }
  return botMentionToken(bot, chatId, server)
}

export const botMentionSpec = {
  name: BOT_MENTION_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    id: { default: '' },
    name: { default: '' },
    chatId: { default: '' },
    server: { default: '' },
    client: { default: '' }
  }),
  renderText: ({ node }) => botMentionText(node.attrs),
  renderHTML: ({ node }) => [
    'span',
    { 'data-native-chat-bot-mention': node.attrs.id },
    botMentionText(node.attrs)
  ]
} satisfies NodeConfig

export function botMentionContent(text: string): JSONContent[] {
  return splitBotMentions(text).map((part) =>
    typeof part === 'string'
      ? { type: 'text', text: part }
      : {
          type: BOT_MENTION_NODE,
          attrs: {
            id: part.id,
            name: part.name,
            chatId: part.chatId ?? '',
            server: part.server ?? '',
            client: part.client ?? ''
          }
        }
  )
}

export function promptDocument(
  text: string,
  inline: (line: string) => JSONContent[] = botMentionContent
): JSONContent {
  return {
    type: 'doc',
    content: text.split('\n').map((line) => ({ type: 'paragraph', content: inline(line) }))
  }
}
