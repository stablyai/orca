// A bot's chat search over everything its host holds: every chat by title, place and last message,
// and every worker by title. The host runs it.
import type { BotChatTreeChat, BotChatTreeItem } from '../chat-tree/bot-chat-tree'
import { isBotGroupMemberSession } from '../groups/bot-group'
import {
  botSearchPhraseMatcher,
  botSearchTextMatcher,
  type BotSearchFolds
} from '../sidebar/bot-sidebar-search'
import { yieldToEventLoop } from '../../concurrency/event-loop-yield'

/** Chat blocks a search returns at most; the rest only count. */
export const BOT_CHAT_SEARCH_LIMIT = 30
/** Matching workers listed under one chat at most. */
export const BOT_CHAT_SEARCH_WORKERS_PER_CHAT = 8
/** Matching gives the event loop a turn this often. */
const MATCH_SLICE_MS = 8

/** An item and the chat that owns it, as a search matches it. */
export type BotChatItem = BotChatTreeItem & { chatId: string }

export type BotChatSearchChat = {
  chatId: string
  title: string
  originLabel?: string
  preview?: string
  origin?: BotChatTreeChat['origin']
  closed?: boolean
  /** The items it owns, newest activity first. */
  items?: readonly BotChatTreeItem[]
}

export type BotChatSearchWorker = {
  key: string
  chatId: string
  title: string
  /** The worker's own chat when it ran in the bot's home and lists only as this worker row. */
  workerChat?: BotChatSearchChat
}

/** One chat a search found: `workerKeys` lists the workers that hit when the chat itself didn't. */
export type BotChatSearchMatch = { chatId: string; workerKeys: string[] | null }

/** `bots.chats.search`'s answer. */
export type BotChatSearchResult = {
  /** The matching chats in `matches` order, each with its matching workers among its own. */
  chats: BotChatTreeChat[]
  /** Whole-phrase matches, then those with only the words, each in list order. */
  matches: BotChatSearchMatch[]
  /** Matching chats past the limit. */
  more: number
}

type TextHit = (text: string) => boolean

function addWorkerKey(keys: Map<string, string[]>, worker: BotChatSearchWorker): void {
  const kept = keys.get(worker.chatId)
  if (kept) {
    kept.push(worker.key)
  } else {
    keys.set(worker.chatId, [worker.key])
  }
}

/** The number a query of the form `370` or `#370` asks for. */
function queriedItemNumber(needle: string): string | undefined {
  return /^#?(\d+)$/.exec(needle)?.[1]
}

/** Finds the item a query names in a chat's items: `370` or `#370` is that number exactly (else a
 *  title holding the text); other text is part of a title, the whole phrase before the words in any
 *  order. Built once per search. */
export function botChatItemMatcher(
  query: string,
  folds: BotSearchFolds = new Map()
): (items: readonly BotChatTreeItem[] | undefined) => BotChatTreeItem | undefined {
  const needle = query.trim().toLocaleLowerCase()
  const number = queriedItemNumber(needle)
  const hasWords = botSearchTextMatcher(query, folds)
  return (items) => {
    if (!needle || !items) {
      return undefined
    }
    return (
      (number === undefined ? undefined : items.find((item) => String(item.number) === number)) ??
      items.find((item) => item.title.toLocaleLowerCase().includes(needle)) ??
      items.find((item) => hasWords(item.title))
    )
  }
}

/** The first `limit` chats that match, and how many more do: whole-phrase matches, then those with
 *  only the query's words, each in the order given (the list's). The owner of an item asked for by
 *  number is always among them. */
export async function matchBotChats(
  chats: readonly BotChatSearchChat[],
  workers: readonly BotChatSearchWorker[],
  query: string,
  {
    limit = BOT_CHAT_SEARCH_LIMIT,
    contentChatIds,
    folds = new Map()
  }: {
    limit?: number
    /** Chats whose conversation text matched, from the host's session search index. */
    contentChatIds?: ReadonlySet<string>
    /** Kept between searches of the same chats, so each text is folded once. */
    folds?: BotSearchFolds
  } = {}
): Promise<{ matches: BotChatSearchMatch[]; more: number }> {
  let sliceStart = performance.now()
  const hasPhrase = botSearchPhraseMatcher(query, folds)
  if (!hasPhrase) {
    return { matches: [], more: 0 }
  }
  const number = queriedItemNumber(needle)
  // A group room session is its room's, not one of the bot's chats: only its workers match.
  const chatHit = (chat: BotChatSearchChat, hit: TextHit): boolean =>
    !isBotGroupMemberSession(chat.chatId) &&
    (chat.items?.some((item) => String(item.number) === number || hit(item.title)) ||
      hit(chat.title) ||
      (chat.originLabel !== undefined && hit(chat.originLabel)) ||
      (chat.preview !== undefined && hit(chat.preview)) ||
      (contentChatIds?.has(chat.chatId) ?? false))
  const workerHit = (worker: BotChatSearchWorker, hit: TextHit): boolean =>
    hit(worker.title) || (worker.workerChat !== undefined && chatHit(worker.workerChat, hit))

  const sliceUsed = (): boolean => performance.now() - sliceStart >= MATCH_SLICE_MS
  const pause = async () => {
    await yieldToEventLoop()
    sliceStart = performance.now()
  }
  const phraseChats = new Set<string>()
  for (const chat of chats) {
    if (chatHit(chat, hasPhrase)) {
      phraseChats.add(chat.chatId)
    }
    if (sliceUsed()) {
      await pause()
    }
  }
  const phraseWorkers = new Map<string, string[]>()
  const otherWorkers: BotChatSearchWorker[] = []
  for (const worker of workers) {
    if (phraseChats.has(worker.chatId)) {
      continue
    }
    if (workerHit(worker, hasPhrase)) {
      addWorkerKey(phraseWorkers, worker)
    } else {
      otherWorkers.push(worker)
    }
    if (sliceUsed()) {
      await pause()
    }
  }

  // Home lists its rooms' workers, so its own word match must not hide one with the phrase.
  const roomHasPhrase = chats.some(
    ({ chatId }) => isBotGroupMemberSession(chatId) && phraseWorkers.has(chatId)
  )
  const hasWords = botSearchTextMatcher(query, folds)
  const wordChats = new Set<string>()
  const wordWorkers = new Map<string, string[]>()
  for (const chat of chats) {
    const listsPhraseWorker =
      phraseWorkers.has(chat.chatId) || (roomHasPhrase && chat.origin === 'home' && !chat.closed)
    if (phraseChats.has(chat.chatId) || listsPhraseWorker) {
      continue
    }
    if (chatHit(chat, hasWords)) {
      wordChats.add(chat.chatId)
    }
    if (sliceUsed()) {
      await pause()
    }
  }
  for (const worker of otherWorkers) {
    if (!wordChats.has(worker.chatId) && workerHit(worker, hasWords)) {
      addWorkerKey(wordWorkers, worker)
    }
    if (sliceUsed()) {
      await pause()
    }
  }

  const phraseMatches: BotChatSearchMatch[] = []
  const wordMatches: BotChatSearchMatch[] = []
  for (const { chatId } of chats) {
    const own = phraseChats.has(chatId) || wordChats.has(chatId)
    const keys = [...(phraseWorkers.get(chatId) ?? []), ...(wordWorkers.get(chatId) ?? [])]
    if (own || keys.length > 0) {
      const found = phraseChats.has(chatId) || phraseWorkers.has(chatId)
      ;(found ? phraseMatches : wordMatches).push({
        chatId,
        workerKeys: own ? null : keys.slice(0, BOT_CHAT_SEARCH_WORKERS_PER_CHAT)
      })
    }
  }
  const matches = [...phraseMatches, ...wordMatches]
  const kept = matches.slice(0, limit)
  const owner =
    number === undefined
      ? undefined
      : chats.find(
          (chat) =>
            !isBotGroupMemberSession(chat.chatId) &&
            chat.items?.some((item) => String(item.number) === number)
        )
  // Newer matches must not push the queried item's owner past the limit.
  const ownerAt = owner ? matches.findIndex((match) => match.chatId === owner.chatId) : -1
  if (ownerAt >= limit) {
    kept[limit - 1] = matches[ownerAt]!
  }
  return { matches: kept, more: Math.max(0, matches.length - limit) }
}
