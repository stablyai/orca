// The Chats search on the desktop panel and the phone: the bot's host matches every chat and worker,
// asked once typing pauses.
import type * as React from 'react'
import type { BotChatTreeChat } from './bot-chat-tree'
import type { BotChatSearchResult } from './bot-chat-search'
import { botChatSearchHits, type BotChatSearchState } from './bot-chat-tree-view'
import { createBotHostSearchHook, type BotHostSearchAsk } from './use-bot-host-search'

export type BotChatSearchAsk = BotHostSearchAsk<BotChatSearchResult>

export type BotChatSearch = BotChatSearchState & {
  /** Asks again after a failed search. */
  retry: () => void
}

/** Built with the caller's own React: desktop and the phone bundle each resolve a different copy. */
export function createBotChatSearchHook(
  react: Pick<typeof React, 'useCallback' | 'useEffect' | 'useMemo' | 'useState'>
) {
  const useBotHostSearch = createBotHostSearchHook(react)
  const { useMemo } = react
  return useBotChatSearch

  /** Null with no query. `ask` must keep its identity while its bot and host do. */
  function useBotChatSearch(
    ask: BotChatSearchAsk,
    chats: readonly BotChatTreeChat[],
    query: string
  ): BotChatSearch | null {
    // A chat gone or new since the last answer (a Delete chat, say) is asked again.
    const chatIds = chats.map((chat) => chat.chatId).join('\n')
    const search = useBotHostSearch(ask, query, chatIds)
    return useMemo(() => {
      if (!search) {
        return null
      }
      const { result, pending, failed, retry } = search
      return {
        hits: result
          ? botChatSearchHits(
              result,
              chats.find((chat) => chat.origin === 'home' && !chat.closed) ?? null
            )
          : [],
        more: result?.more ?? 0,
        pending,
        failed,
        retry
      }
    }, [search, chats])
  }
}
