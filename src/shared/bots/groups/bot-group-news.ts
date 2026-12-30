import { chatPaneKey } from '../../agent-session/view/chat-pane-address'
import type { BotGroupMessage } from './bot-group'

/** When each chat of a room last had news, by the key of its read mark. The room's own key comes
 *  last: it holds the answers of members on other computers, which have no chat here. */
export function botGroupNews(
  roomId: string,
  messages: readonly Pick<BotGroupMessage, 'turns' | 'remoteAsks'>[]
): [paneKey: string, at: number][] {
  const news = new Map<string, number>()
  let room = 0
  for (const { turns, remoteAsks = [] } of messages) {
    for (const { sessionId, newsAt = 0 } of turns) {
      news.set(chatPaneKey(sessionId), Math.max(newsAt, news.get(chatPaneKey(sessionId)) ?? 0))
    }
    room = Math.max(room, ...remoteAsks.map((ask) => ask.reply?.newsAt ?? 0))
  }
  return [...[...news].filter(([, at]) => at > 0), [chatPaneKey(roomId), room]]
}
