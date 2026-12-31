import type * as React from 'react'
import type { BotResultPlace, BotResultPlaces } from '../bots/connectors/bot-result-places'
import { botResultApps } from '../connectors/chat-app-registry'
import { botResultsView, isResultsLink, savedPlaceRef } from './bot-results-choices'

const SEARCH_PAUSE_MS = 300
// The most the host takes.
const MAX_SEARCH = 80
const NO_PLACES: readonly BotResultPlace[] = []

export type AskResultPlaces = (
  asked: { botId: string; saved?: string; query?: string },
  signal: AbortSignal
) => Promise<BotResultPlaces>

type Question = {
  botId: string
  /** Counts openings and retries: each asks anew. */
  opening: number
  saved?: string
  query?: string
}

/** Built with the caller's own React: desktop and the phone bundle each resolve a different copy. */
export function createBotResultPlacesHook({
  useEffect,
  useState
}: Pick<typeof React, 'useEffect' | 'useState'>) {
  return useBotResultPlaces

  /** The answer to this very question from this very computer; any other is as if it never came. */
  function useAnswer(
    ask: AskResultPlaces,
    { botId, opening, saved, query }: Question,
    asks: boolean
  ) {
    const key = JSON.stringify([botId, opening, saved, query])
    const [got, setGot] = useState<{
      ask: AskResultPlaces
      key: string
      answer: BotResultPlaces | null
    } | null>(null)
    useEffect(() => {
      if (!asks) {
        return
      }
      const stop = new AbortController()
      const send = async (): Promise<void> => {
        const params = { botId, ...(saved ? { saved } : {}), ...(query ? { query } : {}) }
        const answer = await ask(params, stop.signal).catch(() => null)
        if (!stop.signal.aborted) {
          setGot({ ask, key, answer })
        }
      }
      const timer = setTimeout(() => void send(), query ? SEARCH_PAUSE_MS : 0)
      return () => {
        stop.abort()
        clearTimeout(timer)
      }
    }, [ask, asks, botId, key, query, saved])
    const current = asks && got?.ask === ask && got.key === key ? got : null
    return {
      waiting: asks && !current,
      failed: current !== null && current.answer === null,
      answer: current?.answer ?? null
    }
  }

  /** Where a bot's results can go, asked anew at each `load`. A saved place is checked at once, so a
   *  reason why it no longer works shows before the list is opened. */
  function useBotResultPlaces({
    ask,
    botId,
    canList,
    saved,
    search
  }: {
    /** Must keep its identity while its bot's computer does. */
    ask: AskResultPlaces
    botId: string
    /** The host lists places for whoever asks; else one is typed. */
    canList: boolean
    saved: string
    /** Words to look for among channels the bot isn't in, or ''. */
    search: string
  }) {
    const [opened, setOpened] = useState<{ opening: number; saved: string } | null>(null)
    // Before the first opening, the saved place as it is now: an editor may read a newer one.
    const asked = opened ?? { opening: 0, saved }
    const list = useAnswer(
      ask,
      { botId, ...asked },
      canList && (asked.opening > 0 || asked.saved !== '')
    )
    const listed = list.answer?.places ?? null
    const query = search.slice(0, MAX_SEARCH)
    const found = useAnswer(
      ask,
      { botId, opening: asked.opening, query },
      canList && listed !== null && query.length > 1
    )
    return {
      load: () => setOpened({ opening: asked.opening + 1, saved }),
      loading: list.waiting,
      failed: list.failed,
      searching: found.waiting,
      searchFailed: found.failed || Boolean(found.answer?.failed?.length),
      /** Null while unknown, and where a place can only be typed. */
      listed,
      found: found.answer?.places ?? NO_PLACES,
      typedOnly: !canList || list.answer?.places === null,
      failedApps: list.answer?.failed ?? [],
      hasMore: Boolean(list.answer?.more?.length || found.answer?.more?.length),
      // Not what was said of the place chosen before this one.
      saved: asked.saved === saved ? list.answer?.saved : undefined
    }
  }
}

export type ResultPlaces = ReturnType<ReturnType<typeof createBotResultPlacesHook>>

type PlacesAsked = Omit<Parameters<ReturnType<typeof createBotResultPlacesHook>>[0], 'ask'>
type ResultsAsked<Source> = Omit<
  Parameters<typeof botResultsView>[0],
  'apps' | 'places' | 'query' | 'asksIssue'
> & {
  /** What the app's own places hook asks through. */
  source: Source
  /** The bot's computer looks channels up in every app, not in Slack alone. */
  anyApp: boolean
  /** It lists the channels too. */
  hasList: boolean
}

/** The whole "Send results to" list, with its search. */
export function createBotResultsHook<Source>(
  { useState }: Pick<typeof React, 'useState'>,
  useBotResultPlaces: (asked: Source & PlacesAsked) => ResultPlaces
) {
  return function useBotResults({ source, anyApp, hasList, ...shown }: ResultsAsked<Source>) {
    const { bot, target, verified } = shown
    const [query, setQuery] = useState('')
    const [asksIssue, setAsksIssue] = useState(false)
    const typed = query.trim()
    const apps = bot
      ? botResultApps(bot).filter((app) => anyApp || !verified || app === 'slack')
      : []
    const places = useBotResultPlaces({
      ...source,
      botId: target.botId,
      // A shared bot's channels are its owner's to see.
      canList: hasList && verified && bot !== null && !bot.shareViewer,
      saved: savedPlaceRef(target.resultsTo),
      // Only Slack has channels a bot can post in before it is in them.
      search:
        apps.includes('slack') && !asksIssue && !isResultsLink(typed) ? typed.replace(/^#/, '') : ''
    })
    const askIssue = (asks: boolean): void => {
      setQuery('')
      setAsksIssue(asks)
    }
    return {
      ...botResultsView({ ...shown, apps, places, query, asksIssue }),
      query,
      setQuery,
      asksIssue,
      askIssue,
      load: places.load
    }
  }
}
