// Who a bot's conversation acts for, as Orca recorded it when the conversation started: the owner, or
// the people a teammate's request or automation came from. Every check on whom a bot may ask reads it.
import type { ConnectorSource } from '../../connectors/external-conversation-link'
import type { ConnectorAskerPlaceKind } from '../../connectors/connector-cloud-contract'

/** A person a request is for; `workspaceId` is null when Orca doesn't know which workspace they asked in. */
export type BotRequestPerson = {
  kind: 'person'
  /** `orca`: a teammate the owner shared the bot with, by their Orca account id. */
  source: ConnectorSource | 'orca'
  userId: string
  name?: string
  workspaceId: string | null
  /** The cloud's verdict for the bot they asked: its owner, or a member the owner added. */
  role: 'owner' | 'member' | null
  /** Where they asked (a channel, a DM, an issue); absent for an automation's event. */
  placeKind?: ConnectorAskerPlaceKind
  /** The Orca account their connector login is linked to, as the cloud stamped it. */
  viaAccount?: string
  /** Theirs too, where they were added by hand under Who can ask: only for what they may change of a bot
   *  on a team. Never beside `viaAccount`. */
  sharedAccount?: string
  /** Orca doesn't know that they wrote it themself, such as a request another assistant passed on: no
   *  permission of theirs comes with it. */
  relayed?: true
  /** The work is theirs. Without it, as in any list from before the mark, they count only for what it may
   *  read and say, as the chat's own people do. */
  asked?: true
}

/** `notOwner`: Orca can't name them, but knows they aren't the owner. */
export type BotRequestAsker =
  | { kind: 'owner' }
  | BotRequestPerson
  | { kind: 'unknown'; notOwner?: true }
  | { kind: 'external'; source: 'a2a'; clientId: string }

/** An asker as a Dispatch keeps them. `as`: the teammate with full access whose work counts as the
 *  owner's. `withOthers`: others wrote in the turn that started it too. */
export type DispatchAsker = BotRequestAsker & { as?: BotRequestPerson; withOthers?: true }

/** The people of a list who asked, without the mark; the owner needs none. */
export const whoAsked = (people: readonly BotRequestAsker[]): BotRequestAsker[] =>
  people.flatMap((one): BotRequestAsker[] => {
    if (one.kind !== 'person') {
      return one.kind === 'owner' || one.kind === 'external' ? [one] : []
    }
    const { asked, ...person } = one
    return asked ? [person] : []
  })

export const askedBy = (one: BotRequestAsker): BotRequestAsker =>
  one.kind === 'person' ? { ...one, asked: true } : one

/** The same people, none of whom wrote what now comes for them: no permission of theirs comes with it. */
export const passedOn = (people: readonly BotRequestAsker[]): BotRequestAsker[] =>
  people.map((one) => (one.kind === 'person' ? { ...one, relayed: true } : one))

export const OWNER_ACTS_FOR = [{ kind: 'owner' }] as const satisfies readonly BotRequestAsker[]

/** Whether every person named is the bots' owner, by Orca's record or the cloud's verdict. */
export function actsForOwner(askers: readonly BotRequestAsker[]): boolean {
  return (
    askers.length > 0 &&
    askers.every(
      (asker) => asker.kind === 'owner' || (asker.kind === 'person' && asker.role === 'owner')
    )
  )
}

/** The host's one tab rule: a chat a teammate started from their own Orca (a new chat or their Home
 *  with a shared agent) opens no tab on the host, whose user didn't start it; it still lists in the
 *  agent's Chats. Unrecorded is the host's own. */
export function opensHostTab(askers: readonly BotRequestAsker[] | undefined): boolean {
  const teammate = (asker: BotRequestAsker) =>
    asker.kind === 'person' && asker.source === 'orca' && asker.role !== 'owner'
  return !askers?.length || !askers.every(teammate)
}

/** The Orca account a person is, for every app: the one place that says so. A bot on a team knows them by
 *  any linked login; any other bot by Slack's alone, and treats people from the other apps as guests. */
export function accountOf(person: BotRequestPerson, onTeam: boolean): string | undefined {
  if (person.source === 'orca') {
    return person.userId
  }
  return onTeam
    ? (person.viaAccount ?? person.sharedAccount)
    : person.source === 'slack'
      ? person.viaAccount
      : undefined
}

/** Whether a chat is a shared teammate's own: every person it acts for is that Orca account, in
 *  Orca or through their linked Slack login. A chat that also acts for anyone else is not theirs. */
export function shareOwnsChat(askers: readonly BotRequestAsker[], accountId: string): boolean {
  return (
    askers.length > 0 &&
    askers.every((asker) => asker.kind === 'person' && accountOf(asker, false) === accountId)
  )
}

/** The one teammate a chat acts for alone (`shareOwnsChat`), by Orca account, whether or not their
 *  share is still there; null for the owner's chat, several people's, or an unrecorded one. */
export function soleTeammateOfActsFor(askers: readonly BotRequestAsker[]): string | null {
  const first = askers[0]
  if (first?.kind !== 'person' || first.role === 'owner') {
    return null
  }
  const account = accountOf(first, false)
  return account && shareOwnsChat(askers, account) ? account : null
}

/** Whom a chat acts for as the cloud keeps it on its thread: its owner, or one teammate; several
 *  people record nothing, which the cloud reads as the owner only. */
export function threadActsFor(
  askers: readonly BotRequestAsker[]
): 'owner' | `member:${string}` | undefined {
  if (actsForOwner(askers)) {
    return 'owner'
  }
  const distinct = distinctAskers(askers)
  const [only] = distinct
  return distinct.length === 1 && only?.kind === 'person' ? `member:${only.userId}` : undefined
}

/** Every asker once, the first kept: a list of people a request is held to, all of them at once. */
export function distinctAskers(askers: readonly DispatchAsker[]): DispatchAsker[] {
  const seen = new Map<string, DispatchAsker>()
  for (const asker of askers) {
    const key =
      asker.kind === 'person'
        ? `person:${asker.source}:${asker.userId}:${asker.workspaceId ?? ''}:${asker.role ?? ''}`
        : asker.kind === 'owner'
          ? `owner:${personKeys(asker)[0]}`
          : asker.kind === 'external'
            ? externalAskerKey(asker)
            : `unknown${asker.notOwner ? ':not-owner' : ''}`
    const known = seen.get(key)
    const relayed = known?.kind === 'person' && asker.kind === 'person' && asker.relayed
    const one: BotRequestAsker =
      known?.kind === 'person' && relayed ? { ...known, relayed } : (known ?? asker)
    const merged = asker.kind === 'person' && asker.asked ? askedBy(one) : one
    seen.set(key, asker.withOthers ? { ...merged, withOthers: true } : merged)
  }
  return [...seen.values()]
}

const externalAskerKey = (asker: Extract<BotRequestAsker, { kind: 'external' }>): string =>
  `external:${asker.source}:${asker.clientId}`

/** One of these is the same for one person wherever they write: the owner and a teammate in an app or in
 *  Orca, and that teammate where their work counts as the owner's; none for someone Orca can't name. */
function personKeys(asker: DispatchAsker): string[] {
  if (asker.kind === 'unknown') {
    return []
  }
  if (asker.kind === 'external') {
    return [externalAskerKey(asker)]
  }
  const person = asker.kind === 'owner' ? asker.as : asker
  if (!person || person.role === 'owner') {
    return ['owner']
  }
  if (person.source === 'orca') {
    return [`account:${person.userId}`]
  }
  const login = `${person.source}:${person.workspaceId ?? ''}:${person.userId}`
  return person.viaAccount ? [login, `account:${person.viaAccount}`] : [login]
}

/** Whether these name one person alone; two Orca can't name may be two. */
export function isOnePerson(askers: readonly DispatchAsker[]): boolean {
  const [one, ...more] = askers.map(personKeys)
  return (
    one !== undefined &&
    more.every((other) => other.some((key) => one.includes(key))) &&
    !askers.some((by) => by.withOthers)
  )
}

/** What started an automation run, as the host recorded it ("Slack message from Carol in #orca"):
 *  the event's source and kind, who did it and where. Never whom it acts for. */
export type AutomationTriggeredBy = {
  source: string
  event?: string
  actor?: string
  actorId?: string
  place?: string
}
