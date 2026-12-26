// The Chats search on the desktop panel and the phone: the bot's host matches every chat and worker,
// asked once typing pauses.
import type * as React from 'react'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import type { BotChatSearchResult } from './bot-chat-search'
import { botChatSearchHits, type BotChatSearchState } from '../chat-tree/bot-chat-tree-view'

/** Typing pauses this long before the host is asked. */
export const BOT_CHAT_SEARCH_DEBOUNCE_MS = 175

export type BotChatSearchAsk = (query: string) => Promise<BotChatSearchResult>

type Answer = {
  request: { ask: BotChatSearchAsk; query: string; attempt: number; chatIds: string }
  result: BotChatSearchResult | 'failed'
}

export type BotChatSearch = BotChatSearchState & {
  messageSearch?: BotChatSearchResult['messageSearch']
  /** Asks again after a failed search. */
  retry: () => void
}

/** Built with the caller's own React: desktop and the phone bundle each resolve a different copy. */
export function createBotChatSearchHook({
  useCallback,
  useEffect,
  useMemo,
  useState
}: Pick<typeof React, 'useCallback' | 'useEffect' | 'useMemo' | 'useState'>) {
  return useBotChatSearch

  /** Null with no query. `ask` must keep its identity while its bot and host do. */
  function useBotChatSearch(
    ask: BotChatSearchAsk,
    chats: readonly BotChatTreeChat[],
    query: string
  ): BotChatSearch | null {
    const trimmed = query.trim()
    const [answer, setAnswer] = useState<Answer | null>(null)
    const [attempt, setAttempt] = useState(0)
    const retry = useCallback(() => setAttempt((count) => count + 1), [])
    // A chat gone or new since the last answer (a Delete chat, say) is asked again.
    const chatIds = chats.map((chat) => chat.chatId).join('\n')
    // A filter can change and change back before the first request returns.
    const request = useMemo(
      () => ({ ask, query: trimmed, attempt, chatIds }),
      [ask, trimmed, attempt, chatIds]
    )
    useEffect(() => {
      if (!request.query) {
        setAnswer(null)
        return
      }
      let current = true
      const timer = setTimeout(() => {
        request
          .ask(request.query)
          .catch(() => 'failed' as const)
          .then((result) => {
            if (current) {
              setAnswer({ request, result })
            }
          })
      }, BOT_CHAT_SEARCH_DEBOUNCE_MS)
      return () => {
        current = false
        clearTimeout(timer)
      }
    }, [request])

    return useMemo(() => {
      if (!request.query) {
        return null
      }
      const pending = answer?.request !== request
      // Keep previous rows between keystrokes, but never across people or hosts.
      const result = answer?.request.ask === request.ask ? answer.result : undefined
      if (result === 'failed') {
        return { hits: [], more: 0, pending, failed: !pending, retry }
      }
      return {
        hits: result
          ? botChatSearchHits(
              result,
              chats.find((chat) => chat.origin === 'home' && !chat.closed) ?? null
            )
          : [],
        more: result?.more ?? 0,
        messageSearch: pending ? undefined : result?.messageSearch,
        pending,
        failed: false,
        retry
      }
    }, [request, answer, chats, retry])
  }
}
