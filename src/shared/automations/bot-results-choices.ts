import { BOT_CHAT_ID_PREFIX } from '../bots/chats/bot-chat-row'
// Where a bot automation's results can go, as one searched list: what it offers, finds and says. The
// desktop and the phone draw it.
import { botResultsPlace } from '../automation-bot-target'
import type { Bot } from '../bot-types'
import type { BotResultPlace } from '../bots/connectors/bot-result-places'
import {
  CHAT_APP_SOURCES,
  CHAT_APPS,
  explicitRefSourceOf,
  isChatAppSource,
  type BotChatAppLinks,
  type ChatAppSource
} from '../connectors/chat-app-registry'
import type { CopyTranslate } from '../i18n/english-translate'
import { parseLinearIssueInput } from '../linear/links'
import { foldSearchText } from '../locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../quick-open/quick-open-path-search'
import type { AutomationBotTarget } from './automation-definition'
import type { ResultPlaces } from './use-bot-result-places'

type ResultsTo = AutomationBotTarget['resultsTo']
type SavedChannel = Extract<ResultsTo, { channel: string }>
type SavedIssue = Extract<ResultsTo, { linearIssue: string }>
export type ResultsBot = Pick<Bot, 'name' | 'linear' | 'shareViewer'> & BotChatAppLinks

export type ResultsRow = {
  id: string
  icon: ChatAppSource | 'linear' | 'chat' | 'thread' | 'none' | 'typed'
  title: string
  detail?: string
  /** No place in an app, so typing may name a channel the list lacks instead. */
  fixed?: true
  /** What picking it saves; without one it is the saved choice. */
  to?: ResultsTo
  /** Picking it leaves the list open to ask for a Linear issue. */
  asksIssue?: true
}
type ResultsSection = {
  key: string
  /** Shown over rows only. */
  heading?: string
  rows: readonly ResultsRow[]
  note?: string | null
}

/** Orders the names that fit what is typed, by the app's own search. */
type RankPlaces = <T extends { displayName: string; project?: string }>(
  named: readonly T[],
  typed: string
) => readonly T[]

export const isResultsLink = (typed: string): boolean => /^https?:\/\//i.test(typed)

/** The Linear issue typed text means. In the search of all places only a link or a key in capitals does, as
 *  a channel may be called team-99. */
export function typedIssueKey(typed: string, onlyIssues: boolean): string | undefined {
  const key = parseLinearIssueInput(typed)?.identifier
  return onlyIssues || isResultsLink(typed) || key === typed ? key : undefined
}

/** Whether typed text may be a channel's name, id, ref or link, for the bot's computer to look up. */
export function mayBeChannel(typed: string): boolean {
  const source = explicitRefSourceOf(typed)
  return typed !== '' && (source === null || isChatAppSource(source))
}

type MatchPlaces = (places: readonly BotResultPlace[], typed: string) => readonly BotResultPlace[]

/** The places whose names fit. A link fits none: which place it is, only the bot's computer can tell. */
export function matchingPlaces(
  places: readonly BotResultPlace[],
  typed: string,
  rank: RankPlaces
): BotResultPlace[] {
  if (isResultsLink(typed)) {
    return []
  }
  // Its # would rank "#harbor-releases" above "#releases" for "rele".
  const named = places.map((place) => ({
    place,
    displayName: place.name.replace(/^#/, ''),
    project: place.workspace
  }))
  return rank(named, typed.replace(/^#/, '')).map(({ place }) => place)
}

/** Whether a listed place is the saved one, which before refs was an id alone. */
export const isSavedPlace = (ref: string, saved: string): boolean =>
  ref === saved.replace(/^feishu:/i, 'lark:') ||
  (/^[A-Z0-9]+$/.test(saved) && ref.startsWith('slack:') && ref.endsWith(`:${saved}`))

const savedChannelOf = (resultsTo: ResultsTo): SavedChannel | null =>
  typeof resultsTo === 'object' && 'channel' in resultsTo ? resultsTo : null
const savedIssueOf = (resultsTo: ResultsTo): SavedIssue | null =>
  typeof resultsTo === 'object' && 'linearIssue' in resultsTo ? resultsTo : null

/** The ref the host is asked about, or '' where results go to no channel. */
export function savedPlaceRef(resultsTo: ResultsTo): string {
  const channel = savedChannelOf(resultsTo)
  return channel?.ref ?? channel?.channel ?? ''
}

function appOf(place: string): ChatAppSource {
  const source = /^feishu:/i.test(place) ? 'lark' : explicitRefSourceOf(place)
  return source && isChatAppSource(source) ? source : 'slack'
}

/** Apps the bot is in more than one workspace of, whose rows say which. */
function appsInSeveral(places: readonly BotResultPlace[]): ReadonlySet<string> {
  const first = new Map<string, string>()
  const several = new Set<string>()
  for (const { app, workspace } of places) {
    if (workspace && (first.get(app) ?? workspace) !== workspace) {
      several.add(app)
    }
    first.set(app, first.get(app) ?? workspace ?? '')
  }
  return several
}

/** The places that are one row each, whatever chat apps the bot is in. */
function plainRows(
  resultsTo: ResultsTo,
  name: string,
  {
    threadReady,
    offersIssue,
    issueLabel
  }: Record<'threadReady' | 'offersIssue', boolean> & {
    issueLabel: string
  },
  t: CopyTranslate
): ResultsRow[] {
  const issue = savedIssueOf(resultsTo)
  const rows: (ResultsRow | false | null)[] = [
    {
      id: 'chat',
      icon: 'chat',
      title: t('automations.botTarget.chat', "{{name}}'s Chat", { name }),
      to: 'chat'
    },
    (threadReady || resultsTo === 'thread') && {
      id: 'thread',
      icon: 'thread',
      title: t('automations.botTarget.resultsToThread', "The event's thread"),
      to: 'thread'
    },
    // Saved with --results-to owner; offered only once saved.
    resultsTo === 'owner' && {
      id: 'owner',
      icon: 'chat',
      title: t('automations.results.ownerDm', 'Your DM')
    },
    issue && { id: 'issue', icon: 'linear', title: botResultsPlace(issue), detail: issueLabel },
    offersIssue && {
      id: 'ask-issue',
      icon: 'linear',
      title: t('automations.results.linearIssueAsk', 'Linear issue…'),
      asksIssue: true
    },
    {
      id: 'none',
      icon: 'none',
      title: t('automations.botTarget.resultsToNone', 'Nowhere'),
      to: 'none'
    }
  ]
  return rows.flatMap((row) => (row ? [{ ...row, fixed: true }] : []))
}

/** The channels that fit what is typed, the saved one once and as saved, also when no list has it. */
function channelRows(
  places: ResultPlaces,
  resultsTo: ResultsTo,
  typed: string,
  match: MatchPlaces
): { savedRow: ResultsRow | null; gone: boolean; joined: ResultsRow[]; others: ResultsRow[] } {
  const channel = savedChannelOf(resultsTo)
  const listed = places.listed ?? []
  const inList = new Set(listed.map(({ ref }) => ref))
  const all = [...listed, ...places.found.filter(({ ref }) => !inList.has(ref))]
  const savedRef = savedPlaceRef(resultsTo)
  const saved = channel && all.find(({ ref }) => isSavedPlace(ref, savedRef))
  const said = places.saved
  const several = appsInSeveral(all)
  const placeRow = (place: BotResultPlace, isSaved: boolean): ResultsRow => ({
    id: `place:${place.ref}`,
    icon: place.app,
    title: place.name,
    detail: several.has(place.app) ? place.workspace : undefined,
    ...(isSaved ? {} : { to: { channel: place.ref, ref: place.ref, label: place.name } })
  })
  const savedRow =
    channel &&
    placeRow(
      saved ?? {
        ref: savedRef,
        app: appOf(savedRef),
        name: (said && 'name' in said && said.name) || botResultsPlace(channel)
      },
      true
    )
  const matches = match(all, typed)
  const rowsOf = (joins: boolean) =>
    matches
      .filter((place) => Boolean(place.joins) === joins)
      .map((place) => placeRow(place, place === saved))
  return {
    savedRow,
    // Apps list only where the bot can post now, while a refusal may be from up to a minute ago.
    gone: !saved && said !== undefined && 'gone' in said,
    joined: [...(savedRow && !saved && !typed ? [savedRow] : []), ...rowsOf(false)],
    others: rowsOf(true)
  }
}

/** The first `most` rows, and the saved one if it is among the rest. */
function capped(rows: ResultsRow[], most: number, savedRow: ResultsRow | null): ResultsRow[] {
  const saved = rows.slice(most).filter(({ id }) => id === savedRow?.id)
  return [...saved, ...rows.slice(0, most)]
}

/** What the typed text itself can mean: a Linear issue, or a channel no list has. */
function typedRows(
  typed: string,
  issue: SavedIssue | null,
  {
    asksIssue,
    offersIssue,
    mayType,
    issueLabel
  }: Record<'asksIssue' | 'offersIssue' | 'mayType', boolean> & { issueLabel: string },
  t: CopyTranslate
): ResultsRow[] {
  const rows: ResultsRow[] = []
  const key = offersIssue && typedIssueKey(typed, asksIssue)
  // The saved issue has its row among the places. Saved as typed, since a link also says which workspace.
  const hasRow = !asksIssue && !isResultsLink(typed) && issue && key === botResultsPlace(issue)
  if (key && !hasRow) {
    const to = { linearIssue: typed, label: key }
    rows.push({ id: 'typed-issue', icon: 'linear', title: key, detail: issueLabel, to })
  }
  // Always there: a list may lack a place, and the bot's computer looks the words up at saving.
  if (!asksIssue && mayType && mayBeChannel(typed)) {
    rows.push({
      id: 'typed-channel',
      icon: 'typed',
      title: t('automations.results.useTyped', 'Use “{{place}}”', { place: typed }),
      to: { channel: typed }
    })
  }
  return rows
}

/** What the list says under its channels: why there are none, or not all. */
function channelNote(
  places: ResultPlaces,
  typed: string,
  name: string,
  /** `found`: something answers what is typed. */
  { mayType, found }: Record<'mayType' | 'found', boolean>,
  t: CopyTranslate
): string | null {
  if (!mayType) {
    return typed
      ? null
      : t(
          'automations.results.connectChatApp',
          'Connect {{name}} to a chat app to send results to a channel.',
          { name }
        )
  }
  if (places.loading) {
    return t('automations.results.loading', 'Loading channels…')
  }
  if (places.searching) {
    return t('automations.results.searching', 'Searching…')
  }
  if (places.typedOnly) {
    return typed ? null : t('automations.results.typeChannel', 'Type a channel, or paste a link.')
  }
  if (places.hasMore && !isResultsLink(typed)) {
    return t(
      'automations.results.more',
      'Not all channels are shown. Type a name or paste a link for the others.'
    )
  }
  if (found) {
    return null
  }
  return typed
    ? t('automations.results.noMatch', 'No channels match your search.')
    : places.failed || places.failedApps.length > 0
      ? null
      : t(
          'automations.results.noChannels',
          "{{name}} isn't in a channel or group yet. Add it to one in the chat app, then open this list again.",
          { name }
        )
}

/** Why the saved choice can't work now, or null. */
function choiceProblem(
  resultsTo: ResultsTo,
  name: string,
  {
    gone,
    noLinear,
    threadReady,
    threadReplies
  }: Record<'gone' | 'noLinear' | 'threadReady' | 'threadReplies', boolean>,
  t: CopyTranslate
): string | null {
  if (gone) {
    return t(
      'automations.results.gone',
      "{{name}} can't post in this channel anymore. Pick another one.",
      { name }
    )
  }
  if (savedIssueOf(resultsTo) && noLinear) {
    return t('automations.results.noLinear', "{{name}} isn't connected to Linear anymore.", {
      name
    })
  }
  if (resultsTo === 'thread' && !threadReady) {
    return threadReplies
      ? t(
          'automations.results.threadNeeds',
          'This works only when an event starts it, in a new conversation each time.'
        )
      : t('automations.results.threadNeedsCloud', "Orca Cloud doesn't support this yet.")
  }
  return null
}

export function botResultsView({
  target: { resultsTo, runsIn, reportChatId },
  bot,
  apps,
  verified,
  hasEventThread,
  threadReplies,
  places,
  query,
  asksIssue,
  match,
  most = Infinity,
  t
}: {
  target: AutomationBotTarget
  /** Null: its computer lists no such bot now. */
  bot: ResultsBot | null
  apps: readonly ChatAppSource[]
  /** The bot's computer answered, so what it lacks is not there. */
  verified: boolean
  /** Only connected apps' events start it, so each run has a thread to answer in. */
  hasEventThread: boolean
  /** The host, or its Orca Cloud, binds an event's run to its thread. */
  threadReplies: boolean
  places: ResultPlaces
  query: string
  /** Asks for a Linear issue instead of a place. */
  asksIssue: boolean
  /** matchingPlaces, with the app's own order. */
  match: MatchPlaces
  /** The most channels to list at once under a heading, for an app that draws every row; the rest are found by typing. */
  most?: number
  t: CopyTranslate
}) {
  const typed = query.trim()
  const name = bot?.name ?? ''
  const issue = savedIssueOf(resultsTo)
  const threadReady = threadReplies && hasEventThread && runsIn === 'new'
  const offersIssue = Boolean(bot?.linear) || issue !== null
  const mayType = savedChannelOf(resultsTo) !== null || !verified || apps.length > 0
  const issueLabel = t('automations.botTarget.linearIssueLabel', 'Linear issue')

  const plain = plainRows(resultsTo, name, { threadReady, offersIssue, issueLabel }, t)
  if (reportChatId) {
    plain.unshift({ id: 'report', icon: 'chat', title: BOT_CHAT_ID_PREFIX + reportChatId })
  }
  const { savedRow, gone, ...fitting } = channelRows(places, resultsTo, typed, match)
  const joined = capped(fitting.joined, most, savedRow)
  const others = capped(fitting.others, most, savedRow)
  const isCut = joined.length < fitting.joined.length || others.length < fitting.others.length
  const typedText = typedRows(typed, issue, { asksIssue, offersIssue, mayType, issueLabel }, t)
  const searchQuery = toComposedSearchQuery(foldSearchText(typed))
  const first = plain.filter(({ title }) =>
    includesComposedSearchText(foldSearchText(title), searchQuery)
  )
  const found = joined.length + others.length + (typed ? first.length + typedText.length : 0) > 0
  const note = channelNote(
    isCut ? { ...places, hasMore: true } : places,
    typed,
    name,
    { mayType, found },
    t
  )
  const sections: ResultsSection[] = asksIssue
    ? [
        {
          key: 'issue',
          rows: typedText,
          note:
            typedText.length > 0
              ? null
              : t('automations.results.issueHelp', 'Type a key like ENG-123, or paste a link.')
        }
      ]
    : [
        { key: 'places', rows: first },
        {
          key: 'joined',
          heading: t('automations.results.channels', 'Channels'),
          rows: joined,
          note: others.length > 0 ? null : note
        },
        {
          key: 'others',
          heading: t('automations.results.joins', '{{name}} joins when it posts', { name }),
          rows: others,
          note: others.length > 0 ? note : null
        },
        { key: 'typed', rows: typedText }
      ]
  const failedApps = places.failed
    ? apps
    : CHAT_APP_SOURCES.filter(
        (app) => places.failedApps.includes(app) || (app === 'slack' && places.searchFailed)
      )
  const selectedId = reportChatId
    ? 'report'
    : savedRow
      ? savedRow.id
      : issue
        ? 'issue'
        : String(resultsTo)
  return {
    chosen: savedRow ?? plain.find(({ id }) => id === selectedId),
    selectedId,
    sections: sections.filter(({ rows, note }) => rows.length > 0 || note),
    placeholder: asksIssue
      ? t('automations.results.issueSearch', 'Issue key or link')
      : t('automations.results.search', 'Search or paste a link'),
    /** Rows for what is typed may still come. */
    waiting: !asksIssue && !isResultsLink(typed) && (places.loading || places.searching),
    failure:
      asksIssue || places.loading || failedApps.length === 0
        ? null
        : t('automations.results.failed', "Couldn't load the channels from {{app}}", {
            app: failedApps.map((app) => CHAT_APPS[app].label).join(', ')
          }),
    problem: choiceProblem(
      resultsTo,
      name,
      { gone, noLinear: verified && !bot?.linear, threadReady, threadReplies },
      t
    )
  }
}
