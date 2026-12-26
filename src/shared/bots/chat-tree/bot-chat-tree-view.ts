// What a Chats tree shows of the host's read, the same on the desktop panel and the phone.
import {
  CHAT_TREE_CAPS,
  botOwnChatTree,
  type BotChatTreeChat,
  type BotChatTreeWorker
} from './bot-chat-tree'
import { shownRowCount } from '../../list-overflow'
import { CONNECTOR_SOURCE_NAMES } from '../../connectors/external-conversation-link'
import type { BotChatSearchResult } from '../chats/bot-chat-search'
import { isBotGroupMemberSession } from '../groups/bot-group'
import { botChatOfPick, type BotChatPersonPick } from '../chats/bot-chat-people'

/** A chat a search found; `matches` lists only the workers that hit when the chat itself didn't. */
export type BotChatSearchHit = {
  chat: BotChatTreeChat
  matches: ReadonlySet<string> | null
  /** The runs of the same automation right after this one, folded into one line under it. */
  olderRuns?: BotChatOlderRuns
}

export type BotChatOlderRuns = {
  chats: BotChatTreeChat[]
  unread: boolean
}

/** Keys each list's groups, by their chats: a group keeps its key as runs join and leave, and while a
 *  search or a shorter list hides it. */
export function botChatRunKeys(): (hits: readonly BotChatSearchHit[]) => Map<string, string> {
  let keys = new Map<string, string>()
  let made = 0
  return (hits) => {
    const next = new Map<string, string>()
    for (const { chat, olderRuns } of hits) {
      const ids = olderRuns ? [chat, ...olderRuns.chats].map(({ chatId }) => chatId) : []
      const taken = new Set(next.values())
      const kept = ids.map((id) => keys.get(id)).find((key) => key && !taken.has(key))
      const key = kept ?? `runs:${(made += 1)}`
      ids.forEach((id) => next.set(id, key))
    }
    keys = new Map([...keys, ...next])
    return next
  }
}

/** Chats in their order, with finished runs of one automation that follow each other as one entry;
 *  never to hide a single run, nor across open and closed, where the time order starts over. */
function foldBotChatRuns(
  chats: readonly BotChatTreeChat[],
  held: (chat: BotChatTreeChat) => boolean
): BotChatSearchHit[] {
  const groups: { of: string | undefined; chats: BotChatTreeChat[] }[] = []
  for (const chat of chats) {
    const of = chat.foldableRunOf && !held(chat) ? chat.foldableRunOf : undefined
    const last = groups.at(-1)
    if (of && last?.of === of && last.chats[0]?.closed === chat.closed) {
      last.chats.push(chat)
    } else {
      groups.push({ of, chats: [chat] })
    }
  }
  return groups.flatMap(({ chats: [newest, ...older] }): BotChatSearchHit[] => {
    if (older.length < 2) {
      return [newest!, ...older].map((chat) => ({ chat, matches: null }))
    }
    const unread = older.some((chat) => chat.unread)
    return [{ chat: newest!, matches: null, olderRuns: { chats: older, unread } }]
  })
}

/** How many of a chat's running and finished workers show; starts at the caps. */
export type BotChatTreeShown = { running: number; finished: number }

export const BOT_CHAT_TREE_FIRST_SHOWN: BotChatTreeShown = {
  running: CHAT_TREE_CAPS.runningShown,
  finished: CHAT_TREE_CAPS.finishedShown
}

export type BotChatTreeSlice = {
  running: BotChatTreeWorker[]
  finished: BotChatTreeWorker[]
  /** Running workers past the shown ones. */
  moreRunning: number
  /** Finished workers past the shown ones. */
  earlier: number
  /** A step was taken, so "Show fewer" applies. */
  stepped: boolean
}

/** A chat's workers as shown: waiting on the owner first, capped, or only a search's matches. */
export function botChatTreeSlice(
  chat: BotChatTreeChat,
  shown: BotChatTreeShown,
  matches: ReadonlySet<string> | null
): BotChatTreeSlice {
  const keep = (worker: BotChatTreeWorker): boolean => !matches || matches.has(worker.key)
  const running = [...chat.running]
    .sort((a, b) => Number(b.state === 'needs-you') - Number(a.state === 'needs-you'))
    .filter(keep)
  const finished = chat.finished.filter(keep)
  if (matches) {
    return { running, finished, moreRunning: 0, earlier: 0, stepped: false }
  }
  const shownRunning = running.slice(0, shownRowCount(chat.runningTotal, shown.running))
  const shownFinished = finished.slice(0, shownRowCount(chat.finishedTotal, shown.finished))
  return {
    running: shownRunning,
    finished: shownFinished,
    moreRunning: chat.runningTotal - shownRunning.length,
    earlier: chat.finishedTotal - shownFinished.length,
    stepped:
      shown.running > BOT_CHAT_TREE_FIRST_SHOWN.running ||
      shown.finished > BOT_CHAT_TREE_FIRST_SHOWN.finished
  }
}

/** A step shows fewer than remain, so the link reads "Show 8 more · N …" rather than "Show N …"; with
 *  one past a step left, the step shows that row too. */
export function botChatTreeStepIsPartial(remaining: number): boolean {
  return shownRowCount(remaining, CHAT_TREE_CAPS.step) < remaining
}

/** The next step of finished workers, and whether the host must be asked for them first. */
export function nextFinishedStep(
  chat: BotChatTreeChat,
  shownFinished: number
): { shown: number; read: boolean } {
  const shown = shownFinished + CHAT_TREE_CAPS.step
  return { shown, read: chat.finished.length < shownRowCount(chat.finishedTotal, shown) }
}

/** A chat with workers starts folded, live or not; a search or the owner's unfold opens it. */
export function botChatIsOpen(
  chat: BotChatTreeChat,
  fold: 'open' | 'folded' | undefined,
  searching: boolean
): boolean {
  const hasWorkers = chat.runningTotal + chat.finishedTotal > 0
  return hasWorkers && (searching || fold === 'open')
}

export type BotChatListView = {
  /** The rows to draw: the first pages of chats in order, or a search's hits. */
  found: BotChatSearchHit[]
  /** Chats past the pages shown; closed ones come last, so they fold into these. */
  older: number
  /** The next step shows all of them. */
  lastStep: boolean
  /** Only an unstarted Home Chat so far, which gets the explainer line. */
  onlyHome: boolean
  /** A search found nothing. */
  noMatch: boolean
  /** A search couldn't run, which is not the same as no match. */
  searchFailed: boolean
  /** Chats a search matched past the ones it lists. */
  moreMatches: number
  /** A person is picked who has no chats. */
  noneFromPick: boolean
}

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** The words of the line that folds an automation's older runs. */
export function botChatOlderRunsLabel(t: Translate, count: number): string {
  return t('bots.chats.moreRuns', '{{count}} more runs', {
    count,
    defaultValue_one: '{{count}} more run'
  })
}

export function botChatSearchScopeNote(
  t: Translate,
  messageSearch: BotChatSearchResult['messageSearch']
): string {
  if (messageSearch === 'disabled') {
    return t(
      'bots.chats.searchIndexOff',
      'Message indexing is off. Search covers chat and worker titles, sources and previews.'
    )
  }
  if (messageSearch === 'unavailable') {
    return t(
      'bots.chats.searchIndexUnavailable',
      'Couldn’t search message history. Search covered chat and worker titles, sources and previews.'
    )
  }
  if (messageSearch === 'searched') {
    return t(
      'bots.chats.searchIndexed',
      'Search covers chat and worker titles, sources, previews and indexed messages.'
    )
  }
  return t(
    'bots.chats.searchScopeUnknown',
    'Search covers chat and worker titles, sources and previews. Older messages may be excluded.'
  )
}

export function botChatMoreMatchesNote(t: Translate, count: number): string {
  return t(
    'bots.chats.moreMatches',
    '{{count}} more matches. Search for more of a name to narrow it.',
    {
      count,
      defaultValue_one: '{{count}} more match. Search for more of a name to narrow it.'
    }
  )
}

/** A host's search answer as rows: each chat, and the workers that hit when the chat itself didn't.
 *  Only the answer shows, shaped as the list is (`botOwnChatTree`): a group room session's matched
 *  workers sit under Home Chat. With no Home in the answer, the list's `home` lends only its header. */
export function botChatSearchHits(
  result: BotChatSearchResult,
  home: BotChatTreeChat | null = null
): BotChatSearchHit[] {
  const answerHome = result.chats.find((chat) => chat.origin === 'home' && !chat.closed)
  const roomHit = result.matches.some((match) => isBotGroupMemberSession(match.chatId))
  const header =
    !answerHome && roomHit && home
      ? { ...home, running: [], runningTotal: 0, finished: [], finishedTotal: 0, failedTotal: 0 }
      : null
  const own = botOwnChatTree({
    chats: header ? [header, ...result.chats] : result.chats,
    workspaceChats: {}
  })
  const homeId = answerHome?.chatId ?? header?.chatId ?? null
  const byId = new Map(own.chats.map((chat) => [chat.chatId, chat]))
  // Each listed chat once, in the answer's order; a room's worker hits join Home's.
  const hits = new Map<string, ReadonlySet<string> | null>()
  for (const match of result.matches) {
    const room = homeId !== null && isBotGroupMemberSession(match.chatId)
    if (room && !match.workerKeys) {
      continue
    }
    const chatId = room ? homeId : match.chatId
    const keys = match.workerKeys ? new Set(match.workerKeys) : null
    const before = hits.get(chatId)
    hits.set(
      chatId,
      before === undefined
        ? keys
        : before === null || keys === null
          ? null
          : new Set([...before, ...keys])
    )
  }
  return [...hits].flatMap(([chatId, matches]) => {
    const chat = byId.get(chatId)
    return chat ? [{ chat, matches }] : []
  })
}

/** What a search shows: the host's answer, or (from a host without the search) the chats read here. */
export type BotChatSearchState = {
  hits: BotChatSearchHit[]
  more: number
  pending: boolean
  /** The host couldn't be asked or failed to answer. */
  failed: boolean
}

/** The Chats list as shown: 8 chats, then 8 more per step; a search shows its own hits. */
export function botChatListView(
  chats: readonly BotChatTreeChat[],
  {
    steps,
    query,
    search,
    first = CHAT_TREE_CAPS.step,
    pick = { kind: 'everyone' },
    held = () => false
  }: {
    steps: number
    query: string
    search: BotChatSearchState | null
    /** Chats shown before the first step; each step adds `CHAT_TREE_CAPS.step`. */
    first?: number
    /** Whose chats show; everyone's by default. */
    pick?: BotChatPersonPick
    /** Chats this device still holds a message of, or couldn't send one to: they never fold. */
    held?: (chat: BotChatTreeChat) => boolean
  }
): BotChatListView {
  const searching = query.trim() !== ''
  const picked = pick.kind !== 'everyone'
  if (picked) {
    chats = chats.flatMap((chat) => botChatOfPick(pick, chat) ?? [])
  }
  const rows = searching ? [] : foldBotChatRuns(chats, held)
  const shown = shownRowCount(rows.length, first + CHAT_TREE_CAPS.step * steps)
  const found = searching
    ? (search?.hits ?? []).flatMap((hit) => {
        const chat = botChatOfPick(pick, hit.chat)
        return chat ? [chat === hit.chat ? hit : { ...hit, chat }] : []
      })
    : rows.slice(0, shown)
  return {
    found,
    older: rows.slice(shown).reduce((sum, row) => sum + 1 + (row.olderRuns?.chats.length ?? 0), 0),
    lastStep: !botChatTreeStepIsPartial(rows.length - shown),
    onlyHome: chats.length === 1 && chats[0].origin === 'home' && chats[0].finishedTotal === 0,
    noMatch:
      searching && search !== null && !search.pending && !search.failed && found.length === 0,
    searchFailed: searching && search?.failed === true,
    moreMatches: searching ? (search?.more ?? 0) : 0,
    noneFromPick: picked && !searching && chats.length === 0
  }
}

/** An unfolded chat's workers in the Chats tab before Show more. */
export const CHATS_TAB_FIRST_WORKERS = 5

/** An unfolded chat's workers in the Chats tab: live ones (waiting on the owner first), then finished,
 *  `limit` at most. `read` says the host must be asked for more finished ones to fill the limit. */
export function chatsTabWorkers(
  chat: BotChatTreeChat,
  limit: number
): { workers: BotChatTreeWorker[]; more: number; read: boolean } {
  const running = [...chat.running].sort(
    (a, b) => Number(b.state === 'needs-you') - Number(a.state === 'needs-you')
  )
  const total = chat.runningTotal + chat.finishedTotal
  const shown = shownRowCount(total, limit)
  const workers = [...running, ...chat.finished].slice(0, shown)
  return {
    workers,
    more: Math.max(0, total - workers.length),
    read: workers.length < shown && chat.finished.length < chat.finishedTotal
  }
}

/** Where a chat came from, for its line: the thread's place or automation's name, else the service. */
export function botChatPlace(chat: BotChatTreeChat): string | null {
  // A run is titled by its automation already ("Upstream sync run 36").
  if (chat.originLabel && !chat.title.startsWith(chat.originLabel)) {
    return chat.originLabel
  }
  return chat.origin === 'slack' || chat.origin === 'linear' || chat.origin === 'github'
    ? CONNECTOR_SOURCE_NAMES[chat.origin]
    : null
}
