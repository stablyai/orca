// The agents other people shared with this Orca account, as main publishes them to the window: each is
// a host the app reaches over Orca Relay by its own environment id.
import type { SharedHostLink } from '../../remote-runtime/relay/client/shared-host-relay-link'
import type { AgentCard } from '../sharing/agent-card-contract'
import type { BotOwnerLeft } from '../sharing/bot-share-role'

type SharedBotHostLink = SharedHostLink

/** Off for now: a shared host that is away reads as a paired server that is away (no send, nothing
 *  held). Every held path reads this; the held code stays for when it comes back. */
export const SHARED_HOSTS_HOLD_WHILE_AWAY: boolean = false

/** A held message as Orca Cloud last reported it: waiting for the host, in its journal, or refused. */
export const SHARED_BOT_HELD_STATES = ['waiting', 'delivered', 'not_sent'] as const
export type SharedBotHeldState = (typeof SHARED_BOT_HELD_STATES)[number]

export type SharedBotHeldView = {
  clientMessageId: string
  /** The chat it is for: one of theirs, or a new chat's placeholder id until the host starts it. */
  sessionId: string
  text: string
  /** The names of the files sealed with it; their bytes stay in main. */
  attachments: string[]
  sentAt: number
  state: SharedBotHeldState
}

export type SharedBotHostView = {
  environmentId: string
  shareId: string
  botId: string
  botName: string
  /** Who shared it: their name, else their email, else their computer's name. */
  ownerName: string
  /** The account it is shared with (the viewer's own), as a phone keeps it; absent until a list from
   *  a computer that names it. */
  accountId?: string
  link: SharedBotHostLink
  /** Accepted here and not live yet, while its one share-list read that waits for the host's offer,
   *  and that offer's dial, are out: it reads as connecting rather than away. Absent from an older main. */
  accepting?: boolean
  /** Its host is on but refused this computer: it has as many connections as it takes. Absent: no. */
  hostFull?: boolean
  /** When Accept on this computer placed its row: it sorts as a bot made then. Absent: accepted
   *  before, or elsewhere, and it keeps its old place. */
  placedAt?: number
  /** Viewer-local sidebar order for this shared agent, kept on this computer. */
  sidebarOrder?: number
  /** Its mascot and one-line purpose as the cloud lists the share, for its row before the host's
   *  own list is read. */
  agentCard?: AgentCard
  botPurpose?: string
  /** Whether a message can be held for the host while it is away (it published its key). */
  holds: boolean
  /** This device's held messages the cloud still reports, oldest first. */
  held: SharedBotHeldView[]
  /** It is no longer shared, because its owner left the team that had it: shown until removed here. */
  ownerLeft?: BotOwnerLeft
  /** Its owner left that team, and its host refuses everyone who has it through the team for now. */
  ownerLeaving?: BotOwnerLeft
}

/** A share as a device lists it, with how that device reaches it; nothing holds while held sends
 *  are off. */
export function sharedBotHostView(
  share: Pick<
    SharedBotHostView,
    | 'environmentId'
    | 'shareId'
    | 'botId'
    | 'botName'
    | 'ownerName'
    | 'accountId'
    | 'placedAt'
    | 'sidebarOrder'
    | 'agentCard'
    | 'botPurpose'
  >,
  reach: Pick<SharedBotHostView, 'link' | 'accepting' | 'hostFull' | 'holds' | 'held'>
): SharedBotHostView {
  const { environmentId, shareId, botId, botName, ownerName, accountId } = share
  const { placedAt, sidebarOrder, agentCard, botPurpose } = share
  const holds = SHARED_HOSTS_HOLD_WHILE_AWAY && reach.holds
  return {
    environmentId,
    shareId,
    botId,
    botName,
    ownerName,
    ...(accountId ? { accountId } : {}),
    ...(placedAt !== undefined ? { placedAt } : {}),
    ...(sidebarOrder !== undefined ? { sidebarOrder } : {}),
    ...(agentCard ? { agentCard } : {}),
    ...(botPurpose ? { botPurpose } : {}),
    ...reach,
    holds,
    held: holds ? reach.held : []
  }
}

/** What main publishes: the shared agents, and whether this account's Orca Cloud takes shares
 *  (its shares route answers); null until it first answers either way. */
export type SharedBotHostsState = {
  hosts: SharedBotHostView[]
  sharing: boolean | null
  /** Shares that wait for this account's Accept or Decline: nothing of them is paired yet. Absent:
   *  none. */
  requests?: SharedBotRequestView[]
}

/** A share offered to this account, before it accepts: who shared what. */
export type SharedBotRequestView = {
  shareId: string
  botId: string
  botName: string
  ownerName: string
  /** The agent's one-line purpose, when its owner gave one. */
  botPurpose?: string
  /** Its mascot and services from its owner's hello; absent from an older host or cloud. */
  agentCard?: AgentCard
}

// A new chat started while the host is away: its id until the host starts it from the first held message.
const NEW_CHAT_PREFIX = 'shared-new-'

export function newSharedBotChatId(uuid: string): string {
  return `${NEW_CHAT_PREFIX}${uuid}`
}

export function isSharedBotNewChatId(sessionId: string | undefined): boolean {
  return sessionId?.startsWith(NEW_CHAT_PREFIX) === true
}

/** Refusals a shared host's call answers with when it didn't reach the host. */
export const SHARED_BOT_HOST_ERRORS = {
  // The host can't be reached and nothing was held for it.
  offline: 'shared_host_offline',
  // The message is held in Orca Cloud until the host is back.
  held: 'shared_host_send_held',
  // Past the cloud's limit for one held message.
  tooLarge: 'shared_host_send_too_large',
  // The owner stopped sharing it: nothing is sent or held.
  unshared: 'shared_host_unshared',
  // The phone failed to take the call to the host at all: nothing was sent.
  failed: 'shared_host_call_failed'
} as const

/** What a call to a host whose share ended answers, on the desktop and the phone. */
export const SHARED_BOT_UNSHARED_MESSAGE = 'This agent is no longer shared.'
