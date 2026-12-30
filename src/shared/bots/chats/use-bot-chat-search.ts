// The Chats search on the desktop panel and the phone: the bot's host matches every chat and worker,
// asked once typing pauses.
import type * as React from 'react'
import { structuralValuesEqual } from '../../collections/structural-value-equality'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import type { BotChatSearchResult } from './bot-chat-search'
import {
  botChatSearchHits,
  type BotChatSearchHit,
  type BotChatSearchState
} from '../chat-tree/bot-chat-tree-view'

/** Typing pauses this long before the host is asked. */
export const BOT_CHAT_SEARCH_DEBOUNCE_MS = 175

export type BotChatSearchAsk = (query: string) => Promise<BotChatSearchResult>

type Answer = {
  ask: BotChatSearchAsk
  query: string
  attempt: number
  result: BotChatSearchResult | 'failed'
  finishedByChat?: ReadonlyMap<string, BotChatTreeChat['finished']>
}

export type BotChatSearch = BotChatSearchState & {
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

  /** Null with no query. `ask` stays stable for the same bot, host and person filter. */
  function useBotChatSearch(
    ask: BotChatSearchAsk,
    chats: readonly BotChatTreeChat[],
    query: string
  ): BotChatSearch | null {
    const trimmed = query.trim()
    const [lastAnswer, setAnswer] = useState<Answer | null>(null)
    const answer = lastAnswer?.ask === ask ? lastAnswer : null
    const [attempt, setAttempt] = useState(0)
    const retry = useCallback(() => setAttempt((count) => count + 1), [])
    // A chat gone or new since the last answer (a Delete chat, say) is asked again.
    const chatIds = chats.map((chat) => chat.chatId).join('\n')
    useEffect(() => {
      if (!trimmed) {
        return
      }
      let current = true
      const timer = setTimeout(() => {
        ask(trimmed)
          .catch(() => 'failed' as const)
          .then((result) => {
            if (current) {
              setAnswer({ ask, query: trimmed, attempt, result })
            }
          })
      }, BOT_CHAT_SEARCH_DEBOUNCE_MS)
      return () => {
        current = false
        clearTimeout(timer)
      }
    }, [ask, trimmed, attempt, chatIds])

    const view = useMemo(() => {
      if (!trimmed) {
        return null
      }
      const pending = answer?.query !== trimmed || answer.attempt !== attempt
      if (answer?.result === 'failed') {
        return { search: { hits: [], more: 0, pending, failed: !pending, retry } }
      }
      // The last answer stays up while the next is asked, so rows don't blank between keys.
      const live = new Map(chats.map((chat) => [chat.chatId, chat]))
      const hits = answer
        ? botChatSearchHits(
            answer.result,
            chats.find((chat) => chat.origin === 'home' && !chat.closed) ?? null
          )
        : []
      let updated: Map<string, BotChatTreeChat['finished']> | undefined
      const search = {
        hits: hits.flatMap<BotChatSearchHit>(({ chat: hit, matches }) => {
          const chat = live.get(hit.chatId)
          if (!chat) {
            return []
          }
          if (!matches) {
            return [{ chat, matches }]
          }
          const running = chat.running.filter((worker) => matches.has(worker.key))
          const finished = chat.finished.filter((worker) => matches.has(worker.key))
          // Search can include older finished workers beyond the live tree's page.
          const known = new Set([...running, ...finished].map((worker) => worker.key))
          const previous = answer?.finishedByChat?.get(hit.chatId) ?? hit.finished
          for (const worker of previous) {
            if (matches.has(worker.key) && !known.has(worker.key)) {
              finished.push(worker)
              known.add(worker.key)
            }
          }
          // Keep newly finished matches when later completions push them off the live page.
          if (!pending && !structuralValuesEqual(previous, finished)) {
            updated ??= new Map(answer?.finishedByChat)
            updated.set(hit.chatId, finished)
          }
          return [
            {
              chat: {
                ...chat,
                running,
                runningTotal: running.length,
                finished,
                finishedTotal: finished.length,
                failedTotal: finished.filter((worker) => worker.state === 'failed').length
              },
              matches
            }
          ]
        }),
        more: answer?.result.more ?? 0,
        pending,
        failed: false,
        retry
      }
      return { search, updated }
    }, [trimmed, answer, attempt, chats, retry])

    const finishedByChat = view?.updated
    useEffect(() => {
      if (answer && finishedByChat) {
        setAnswer((current) => (current === answer ? { ...answer, finishedByChat } : current))
      }
    }, [answer, finishedByChat])
    return view?.search ?? null
  }
}
