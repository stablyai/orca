// Where a bot's new memories came from, as Orca saw it: the messages that started its turns, never
// the bot's say-so. A label is what MEMORY.md and Settings show after "from"; null is the owner.
import type { AgentJournalCursor } from '../../agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../agent-session/journal/agent-session-journal-types'
import { isOwnerSourcedBotItemMail } from '../items/bot-item-owner'
import type { ConnectorMessageAsker } from '../../connector-message-asker'
import { connectorSourceName } from '../../connectors/external-conversation-link'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

/** After a sequence, or after a saved position while the chat is still in its epoch. */
export type BotMemoryAfter = number | AgentJournalCursor | null

const MAX_LABEL_LENGTH = 200
const MAX_URL_LENGTH = 300
/** A label shows 200 characters and each place, and each person of a place, adds at least one
 *  after cleaning: a 201st place or a place's 201st person starts past them. */
const BOT_MEMORY_SOURCES_SHOWN = MAX_LABEL_LENGTH

/** A chat's outside sources, small enough to cross from the journal worker whatever the chat holds:
 *  places in first-seen order with their people, and up to two links (one is shown, two none). */
export type BotMemorySources = {
  places: { place: string; people: string[] }[]
  urls: string[]
}

/** One line, nothing that reads as Orca's own marks. */
export function cleanBotMemoryLabel(text: string): string {
  return sliceAtCodeUnitLimit(text.replace(SEPARATORS, ' ').trim(), MAX_LABEL_LENGTH)
}

export function withBotMemoryLink(label: string, url: string | undefined): string {
  return url && url.length <= MAX_URL_LENGTH && /^https:\/\/[^\s<>]+$/.test(url)
    ? `${label} <${url}>`
    : label
}

const OWNER = 'the owner'
export const ANOTHER_AGENT = 'another agent'

/** An outside name, as a label shows it: it can't end its entry or read as Orca's own `OWNER`, not
 *  even where the label's cut ends it ("the ownership"). */
function outsideName(raw: string): string {
  return raw
    .replace(SEPARATORS, ' ')
    .replaceAll(';', ',')
    .replace(/\bthe owner/gi, 'the-owner')
}

type OutsideSource = { place: string; person?: string; url?: string }
export type BotMemoryRowSource = OutsideSource

const SEPARATORS = /[\u00b7<>\s]+/g
const VISIBLE = /[^\u00b7<>\s]/

/** The text up to where it holds more than a label shows once cleaned: any rest is never seen. A
 *  long one has its separator runs collapsed first, as cleaning would, so its size is bounded too. */
function shown(raw: string): string {
  const text = raw.length > MAX_LABEL_LENGTH * 4 ? raw.replace(SEPARATORS, ' ') : raw
  let kept = 0
  for (let index = 0; index < text.length; index += 1) {
    if (VISIBLE.test(text[index]!) && ++kept > MAX_LABEL_LENGTH) {
      return text.slice(0, index + 1)
    }
  }
  return text
}

/** A link longer than a label carries is never shown; one character over still tells it apart. */
const shownUrl = (url: string): string => url.slice(0, MAX_URL_LENGTH + 1)

function askerSource(asker: ConnectorMessageAsker): OutsideSource {
  const app = connectorSourceName(asker)
  // A Slack channel id reads as noise; the link names the place.
  const place = asker.source === 'slack' ? app : `${app} ${asker.place.id}`
  return { place, person: asker.name ?? asker.userId, ...(asker.url ? { url: asker.url } : {}) }
}

export function botMemoryRowSource(body: AgentJournalItemBody): OutsideSource | null {
  const source = rawOutsideSource(body)
  return source
    ? {
        place: shown(source.place),
        ...(source.person ? { person: shown(source.person) } : {}),
        ...(source.url ? { url: shownUrl(source.url) } : {})
      }
    : null
}

function rawOutsideSource(body: AgentJournalItemBody): OutsideSource | null {
  if (body.kind !== 'message' || body.role !== 'user') {
    return null
  }
  if (body.memorySource) {
    const linked = /^(.*?)\s*<(https:\/\/[^\s<>]+)>$/.exec(body.memorySource)
    return linked ? { place: linked[1], url: linked[2] } : { place: body.memorySource }
  }
  if (body.origin === 'connector') {
    return body.asker ? askerSource(body.asker) : { place: 'a connector message' }
  }
  return isAnotherAgentsMail(body) ? { place: ANOTHER_AGENT } : null
}

/** Mail from an agent, unless it only passes on the owner's own item update. */
export function isAnotherAgentsMail(body: AgentJournalItemBody): boolean {
  return (
    body.kind === 'message' &&
    body.role === 'user' &&
    !body.memorySource &&
    body.origin !== 'connector' &&
    Boolean(body.from) &&
    !isOwnerSourcedBotItemMail(body.from)
  )
}

/** Gathers sources from rows or other gatherings, in order, keeping only what a label can show. */
export function gatherBotMemorySources() {
  const places = new Map<string, Set<string>>()
  const urls = new Set<string>()
  const link = (url: string | undefined): void => {
    if (url && urls.size < 2) {
      urls.add(url)
    }
  }
  const add = (place: string, person?: string): void => {
    let people = places.get(place)
    if (!people) {
      if (places.size >= BOT_MEMORY_SOURCES_SHOWN) {
        return
      }
      people = new Set()
      places.set(place, people)
    }
    if (person && people.size < BOT_MEMORY_SOURCES_SHOWN) {
      people.add(person)
    }
  }
  const source = (found: OutsideSource | null): void => {
    if (found) {
      add(found.place, found.person)
      link(found.url)
    }
  }
  return {
    source,
    row: (body: AgentJournalItemBody): void => source(botMemoryRowSource(body)),
    sources: ({ places: from, urls: links }: BotMemorySources): void => {
      for (const { place, people } of from) {
        add(place)
        people.forEach((person) => add(place, person))
      }
      links.forEach(link)
    },
    read: (): BotMemorySources => ({
      places: [...places].map(([place, people]) => ({ place, people: [...people] })),
      urls: [...urls]
    })
  }
}

/** The sources of these rows. */
export function botMemorySourcesOf(bodies: Iterable<AgentJournalItemBody>): BotMemorySources {
  const gathered = gatherBotMemorySources()
  for (const body of bodies) {
    gathered.row(body)
  }
  return gathered.read()
}

/**
 * The label for facts written in a window with these sources: null when only the owner spoke, else
 * every outside source among them ("Slack, Dana + Bob"). Queued turns can end together, and nothing
 * tells reliably which wrote what, so an outside turn's label covers the whole window. When
 * the turn held the owner's message and agent mail (`ownerAndAgent`), both are named, first, so the
 * cut keeps them.
 */
export function botMemorySourceLabel(
  all: readonly BotMemorySources[],
  ownerAndAgent = false
): string | null {
  const gathered = gatherBotMemorySources()
  all.forEach(gathered.sources)
  const { places, urls } = gathered.read()
  if (places.length === 0 && !ownerAndAgent) {
    return null
  }
  const outside = places.map(({ place, people }) =>
    outsideName(people.length > 0 ? `${place}, ${people.join(' + ')}` : place)
  )
  const label = ownerAndAgent
    ? [OWNER, ANOTHER_AGENT, ...outside.filter((entry) => entry !== ANOTHER_AGENT)]
    : outside
  return withBotMemoryLink(
    cleanBotMemoryLabel(label.join('; ')),
    urls.length === 1 ? urls[0] : undefined
  )
}
