// A search the bot's host answers, asked once typing pauses: the Chats and Items searches on the desktop
// panel and the phone.
import type * as React from 'react'

/** Typing pauses this long before the host is asked. */
export const BOT_HOST_SEARCH_DEBOUNCE_MS = 175

export type BotHostSearchAsk<R> = (query: string) => Promise<R>

export type BotHostSearch<R> = {
  /** The last answer, null before one or after a failed one. It stays up while the next is asked, so
   *  rows don't blank between keys. */
  result: R | null
  /** The query as typed now has no answer yet. */
  pending: boolean
  /** The host couldn't be asked or failed to answer. */
  failed: boolean
  /** Asks again after a failed search. */
  retry: () => void
}

type Answer<R> = { query: string; attempt: number; result: R | 'failed' }

/** Built with the caller's own React: desktop and the phone bundle each resolve a different copy. */
export function createBotHostSearchHook({
  useCallback,
  useEffect,
  useMemo,
  useState
}: Pick<typeof React, 'useCallback' | 'useEffect' | 'useMemo' | 'useState'>) {
  return useBotHostSearch

  /** Null with no query. `ask` must keep its identity while its bot and host do; a new `freshness`
   *  (what the host searches changed) asks again with the last answer still up. */
  function useBotHostSearch<R extends object>(
    ask: BotHostSearchAsk<R>,
    query: string,
    freshness: unknown
  ): BotHostSearch<R> | null {
    const trimmed = query.trim()
    const [answer, setAnswer] = useState<Answer<R> | null>(null)
    const [attempt, setAttempt] = useState(0)
    const retry = useCallback(() => setAttempt((count) => count + 1), [])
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
              setAnswer({ query: trimmed, attempt, result })
            }
          })
      }, BOT_HOST_SEARCH_DEBOUNCE_MS)
      return () => {
        current = false
        clearTimeout(timer)
      }
    }, [ask, trimmed, attempt, freshness])

    return useMemo(() => {
      if (!trimmed) {
        return null
      }
      const pending = answer?.query !== trimmed || answer.attempt !== attempt
      if (answer?.result === 'failed') {
        return { result: null, pending, failed: !pending, retry }
      }
      return { result: answer?.result ?? null, pending, failed: false, retry }
    }, [trimmed, answer, attempt, retry])
  }
}
