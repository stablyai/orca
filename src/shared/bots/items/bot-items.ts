// Bot items: what a bot is doing for its owner and what it needs from them. One list per host; each
// item belongs to one bot and one of its chats. The host's store is the truth; this is the wire shape.
import type { AutomationLabelTrigger } from '../../automations/automation-wait-label'
import type { BotItemDescriptionFields } from './bot-item-description-snippet'
import type { BotItemQuestion } from './bot-item-question-view'
import type { BotChatPerson } from '../chat-tree/bot-chat-tree'

/** Waiting: its work waits on something outside the bot and its owner; Needs you waits on the owner. */
export const BOT_ITEM_STATUSES = [
  'planned',
  'working',
  'waiting',
  'needs_you',
  'done',
  'canceled'
] as const
export type BotItemStatus = (typeof BOT_ITEM_STATUSES)[number]

/** What a Waiting item waits on, structured so a panel can say 执行 / 等待 / 需要你: `self` (the same
 *  role still running), `worker`, another `bot`, the `owner`, or something `external`. */
export const BOT_ITEM_WAIT_ON_TYPES = ['self', 'worker', 'bot', 'owner', 'external'] as const
export type BotItemWaitOnType = (typeof BOT_ITEM_WAIT_ON_TYPES)[number]
export type BotItemWaitOn = { type: BotItemWaitOnType; ref?: string }

/** A status event's structured wait, when it was written by a host that has it. */
export function botItemWaitOnOf(value: unknown): BotItemWaitOn | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const { type, ref } = value as { type?: unknown; ref?: unknown }
  if (typeof type !== 'string' || !BOT_ITEM_WAIT_ON_TYPES.includes(type as never)) {
    return undefined
  }
  return {
    type: type as BotItemWaitOn['type'],
    ...(typeof ref === 'string' && ref ? { ref } : {})
  }
}

/** Orca's own wait: every worker on the item stopped on its agent's usage limit. */
export const BOT_ITEM_USAGE_LIMIT_WAIT = 'usage-limit'

/** Orca's own wake sources for a Waiting item, derived from active PR watches, enabled linked
 *  automations, the usage-limit wait, and the one-time check-back history — never from the note
 *  or a selected waiting role. */
export type BotItemWaitWake = {
  /** Active PR watch subjects (`owner/repo#n`) on this item. */
  watches: string[]
  /** Ids of enabled automations linked to this item. */
  automations: string[]
  /** Orca's one-time check-back on a note-only wait: when it is due (and whether the owning bot is
   *  paused), or when it already fired. A paused bot's check-back cannot run until it resumes. */
  checkBack?: { dueAt: number; botPaused?: true } | { firedAt: number }
  /** Orca resumes this wait when the agent's usage limit resets. */
  usageLimit?: true
  /** No active watch/automation will wake the bot; Planned may fit better and Waiting stays manual. */
  considerPlanned?: true
}

export const BOT_ITEM_OPEN_STATUSES: readonly BotItemStatus[] = [
  'planned',
  'working',
  'waiting',
  'needs_you'
]

/** What the owner's status pickers offer: Waiting only where the item's host has it. */
export function botItemPickerStatuses(waiting: boolean): readonly BotItemStatus[] {
  return waiting ? BOT_ITEM_STATUSES : BOT_ITEM_STATUSES.filter((status) => status !== 'waiting')
}

export const isOpenBotItemStatus = (status: BotItemStatus): boolean =>
  BOT_ITEM_OPEN_STATUSES.includes(status)

/** Refused writes, by code: an item that isn't there, a closed item's fields, a field write from a bot
 *  that doesn't own it, a file a newer Orca changed, and a snooze from a view the bot has since changed. */
export const BOT_ITEM_ERROR_CODES = [
  'not_found',
  'item_closed',
  'not_owner',
  'items_read_only',
  'items_unavailable',
  'item_changed',
  'item_has_open_work',
  // From hosts that recorded answers (v1.4.265); this host no longer refuses with it.
  'question_closed'
] as const
export type BotItemErrorCode = (typeof BOT_ITEM_ERROR_CODES)[number] | 'invalid_argument'

/** Item writes act as the calling bot chat, so the CLI sends its session and the host verifies it. */
export const BOT_ITEM_WRITE_METHOD_NAMES = [
  'bots.items.add',
  'bots.items.set',
  'bots.items.comment',
  'bots.items.done',
  'bots.items.cancel',
  'bots.items.link',
  'bots.items.reassign'
] as const

/** Item reads see only what the calling chat or worker may reach, so the CLI names its caller too. */
export const BOT_ITEM_READ_METHOD_NAMES = ['bots.items.list', 'bots.items.show'] as const

/** Longer text is refused, so details go in a file the item links. */
export const BOT_ITEM_LIMITS = {
  title: 200,
  description: 20_000,
  doneMeans: 2_000,
  text: 8_000,
  /** What a Waiting item waits on: one line. */
  wait: 200,
  /** A sanity bound, not a budget: a busy item gathers hundreds of workers. */
  links: 1_000,
  /** A group's rooms and threads hold one session per member, and keep each one a member left. */
  listChatsMax: 5_000,
  listPage: 50,
  /** Also the most items one list read names by uid. */
  listPageMax: 100,
  eventsPage: 50
} as const

export const BOT_ITEM_LINK_KINDS = ['dispatch', 'pr', 'url', 'file', 'automation'] as const
export type BotItemLinkKind = (typeof BOT_ITEM_LINK_KINDS)[number]

export type BotItemChatKind = 'home' | 'chat' | 'thread' | 'automation'

/** A worker's state as the item sees it: `unknown` when orchestration can't be read, `missing` when its
 *  records are gone; neither is evidence of success or failure. */
export type BotItemWorkerState =
  | 'working'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'unknown'
  | 'missing'

/** A linked worker that may still be working: running, or unreadable. */
export const isLiveBotItemWorker = (state: BotItemWorkerState): boolean =>
  state === 'working' || state === 'unknown'

/** An item with a linked worker that may still be working: mobile's In progress glyph spins. */
export const isBotItemLive = (item: Pick<BotItem, 'links'>): boolean =>
  item.links.some(
    (l) =>
      l.kind === 'dispatch' && (l.state === 'working' ? l.idle !== true : l.state === 'unknown')
  )

/** An item with a live worker or an active linked wait that will wake the bot for it. */
export function botItemHasLiveWake(item: Pick<BotItem, 'links'>): boolean {
  return item.links.some(
    (link) =>
      (link.kind === 'dispatch' && isLiveBotItemWorker(link.state)) ||
      (link.kind === 'automation' && link.active)
  )
}

/** An item with a live worker, active linked wait, or cached open/draft PR. */
export const botItemHasOpenWork = (item: Pick<BotItem, 'links'>): boolean =>
  botItemHasLiveWake(item) ||
  item.links.some(
    (l) =>
      (l.kind === 'pr' || l.kind === 'dispatch') &&
      l.pr?.shown === true &&
      (l.pr.state === 'open' || l.pr.state === 'draft')
  )

export type BotItemPullRequest =
  | {
      shown: true
      ref: string
      number: number
      url: string
      state: 'open' | 'draft' | 'merged' | 'closed'
      checks: string | null
      review: string | null
      /** The cache's title; absent from hosts before titles were passed. */
      title?: string | null
      /** When the host's PR cache read it: never passed off as live. */
      checkedAt: number | null
      /** The host's worktree the PR is read for (a local worker's), so a desktop showing it can
       *  re-read it once it is stale; absent for a PR linked on its own. */
      worktreeId?: string | null
    }
  /** Server-hosted work: no remote PR read yet. */
  | { shown: false; reason: 'server' }

export type BotItemIssue = { title: string; state: 'open' | 'closed' }

export type BotItemLinkView =
  | {
      kind: 'dispatch'
      ref: string
      /** The lineage's newest Dispatch, when a follow-up continued the linked one. */
      latest: string | null
      title: string | null
      state: BotItemWorkerState
      /** The turn ended while the dispatch remains open. */
      idle?: true
      /** The worker's agent, when the host knows it. */
      agent?: string
      /** Its start failed before an agent ran, so there is no worker to open. Absent from older hosts. */
      neverStarted?: true
      host: string | null
      /** The paired server's id on the bot's host; never derived from its display name. */
      hostEnvironmentId?: string
      /** Activity read from orchestration's own records, never copied onto the item. */
      startedAt: number | null
      settledAt: number | null
      /** The report the worker ended with: its result. */
      report: { subject: string; body: string | null } | null
      /** Why it ended, as the chat's worker strip shows it. Absent from older hosts. */
      reason?: string | null
      pr: BotItemPullRequest | null
    }
  | { kind: 'pr'; ref: string; pr: BotItemPullRequest | null }
  /** `issue`: a GitHub issue link the host's issue cache has read. */
  | { kind: 'url'; ref: string; issue?: BotItemIssue }
  | { kind: 'file'; ref: string }
  /** `automations create --item`: a wait or schedule that will wake the bot for it. `active`: it still
   *  exists and is on. */
  | {
      kind: 'automation'
      ref: string
      name: string | null
      active: boolean
      /** Its triggers while it exists, for its label; absent from older hosts. */
      on?: AutomationLabelTrigger[]
      /** When an active wait's deadline or schedule next wakes the bot; absent from older hosts or event-only waits with no deadline. */
      wakesAt?: number
    }

/** One link per worker: a bot can link several steps of one follow-up chain, and each step reads as the
 *  chain's newest Dispatch, so all but the first are the same worker again. */
export function botItemLinksOnePerChain(links: readonly BotItemLinkView[]): BotItemLinkView[] {
  const chains = new Set<string>()
  return links.filter((link) => {
    if (link.kind !== 'dispatch') {
      return true
    }
    const chain = link.latest ?? link.ref
    if (chains.has(chain)) {
      return false
    }
    chains.add(chain)
    return true
  })
}

export type BotItemActor =
  | { kind: 'bot'; botId: string; chatId: string }
  /** The owner, or with `person` a teammate on a shared agent acting from their own panel as the owner
   *  does. Events from before teammates name no one: the owner's. */
  | { kind: 'owner'; device?: string; person?: BotChatPerson }
  | { kind: 'orca'; why: string }

/** Who acts on an item: its owning bot or the human owner; never an ephemeral worker. */
export type BotItemAssignee =
  | { kind: 'bot'; botId: string; name: string | null }
  | { kind: 'owner' }
export function botItemAssignee(item: Pick<BotItem, 'owner' | 'assignee'>): BotItemAssignee {
  return item.assignee ?? { kind: 'bot', botId: item.owner.botId, name: item.owner.name }
}

export const BOT_ITEM_EVENT_KINDS = [
  'made',
  'edited',
  'status',
  'commented',
  'linked',
  'reassigned',
  'snoozed',
  'unsnoozed',
  /** A linked automation ended: ran on its event or deadline, expired, or was cancelled. */
  'wait_ended'
] as const
export type BotItemEventKind = (typeof BOT_ITEM_EVENT_KINDS)[number]

/** Files besides images on one comment, as `bot reply --file` takes. */
export const BOT_ITEM_COMMENT_FILE_MAX_COUNT = 10

/** An image on a comment: a committed chat attachment on the bot's host, named and sized there. */
export type BotItemCommentImage = { path: string; name: string; bytes: number }

/** A `commented` event's images, dropping any entry a newer or damaged record shaped otherwise. */
export function botItemCommentImages(data: Record<string, unknown>): BotItemCommentImage[] {
  return Array.isArray(data.images)
    ? data.images.flatMap((image: unknown) =>
        typeof image === 'object' &&
        image !== null &&
        'path' in image &&
        typeof image.path === 'string' &&
        'name' in image &&
        typeof image.name === 'string' &&
        'bytes' in image &&
        typeof image.bytes === 'number'
          ? [{ path: image.path, name: image.name, bytes: image.bytes }]
          : []
      )
    : []
}

/** A skill the owner picked in a comment, by the file on the bot's host its agent loads it from. */
export type BotItemCommentSkill = { name: string; path: string }

export function botItemCommentSkills(data: Record<string, unknown>): BotItemCommentSkill[] {
  return Array.isArray(data.skills)
    ? data.skills.flatMap((skill: unknown) =>
        typeof skill === 'object' &&
        skill !== null &&
        'name' in skill &&
        typeof skill.name === 'string' &&
        'path' in skill &&
        typeof skill.path === 'string'
          ? [{ name: skill.name, path: skill.path }]
          : []
      )
    : []
}

export type BotItemEvent = {
  id: string
  kind: BotItemEventKind
  actor: BotItemActor
  data: Record<string, unknown>
  at: number
}

/** The owner's newest comment as its chat has it: `sessionId`, the chat it was mailed to; `read` once the
 *  agent took it in. Which reply has it, the chat's status says. */
export type BotItemCommentMail = {
  eventId: string
  sessionId: string
  read?: true
}

export type BotItem = BotItemDescriptionFields & {
  uid: string
  number: number
  owner: { botId: string; name: string | null }
  /** Who is assigned to act on this item: the owning bot (default) or the human owner. Absent from older hosts. */
  assignee?: BotItemAssignee
  title: string
  doneMeans: string | null
  status: BotItemStatus
  /** `gone`: the host read its chats and this one's record is deleted, so its comments take no attachments.
   *  `wasHome`: on a plain chat, whether the item was recorded in a Home Chat. Older hosts omit it. */
  chat: { id: string; kind: BotItemChatKind; title: string | null; gone?: true; wasHome?: boolean }
  madeBy: { botId: string; name: string | null; chatId: string } | null
  /** The teammates it is for, on the owner's list; absent for the owner's own and from older hosts. */
  people?: BotChatPerson[]
  /** Needs you: the agent's comment asking the owner. `gist`: its body's first line; `decisions`: its
   *  question lines (`--ask`) and their quick replies (`--option`); `images`: attached images (absent on older hosts). */
  question: BotItemQuestion | null
  /** The ask waiting on the owner, which can be older than `question` when a later question left it
   *  open, and can outlast the Needs you another ask's answer ended; the item's view reads back to it.
   *  Absent from older hosts and from lists. */
  waitingAsk?: string
  /** Only in the item's own view, while its newest comment is unanswered. Older hosts omit it. */
  commentMail?: BotItemCommentMail
  closeNote: string | null
  /** Waiting: what it waits on, and when that was set. `on`/`role` are optional structured fields;
   *  `wake` is derived from what Orca is actually watching, not from the note or role. */
  wait?: {
    text: string
    at: number
    on?: BotItemWaitOn
    role?: string
    wake?: BotItemWaitWake
  } | null
  links: BotItemLinkView[]
  version: number
  lastEventId: string
  /** The newest event anyone but the owner made: what the Items tab's unseen mark compares. */
  othersLastEventId: string
  /** Hidden from its group until then, keeping its status; past, it is back. Null: not snoozed. */
  snoozedUntil: number | null
  lastActivityAt: number
  createdAt: number
  updatedAt: number
  closedAt: number | null
}

/** How the Items list and item view show an item's number: `#35`. */
export const formatBotItemNumber = (number: number): string => `#${number}`

export function botItemEventId(id: number): string {
  return `e${id}`
}

/** `e41` or `41`; null for anything else. */
export function parseBotItemEventId(value: string): number | null {
  const match = /^e?(\d+)$/.exec(value.trim())
  return match ? Number(match[1]) : null
}

/** An item's number as Orca shows it: `7`, `#7` in the app, `item:7` in a link; null for a uid. */
export function parseBotItemNumber(value: string): number | null {
  const match = /^(?:#|item:)?(\d+)$/.exec(value.trim())
  return match ? Number(match[1]) : null
}

/** A PR ref as people write it: `owner/repo#41230`. */
export function parseBotItemPrRef(value: string): { repo: string; number: number } | null {
  const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(value.trim())
  return match ? { repo: match[1]!, number: Number(match[2]) } : null
}

export function botItemPrUrl(ref: string): string | null {
  const parsed = parseBotItemPrRef(ref)
  return parsed ? `https://github.com/${parsed.repo}/pull/${parsed.number}` : null
}

const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i

/** `owner/repo#n` for a GitHub pull request URL; null for anything else. */
export function botItemPrRefOfUrl(url: string): string | null {
  const match = PR_URL.exec(url.trim())
  return match ? `${match[1]}#${match[2]}` : null
}

/** `owner/repo#n` from that or from a link to the pull request or any page under it, such as its
 *  /changes tab or one of its commits; null for anything else. */
export function parseGitHubPrRefOrLink(raw: string): string | null {
  const trimmed = raw.trim()
  const match =
    /^([\w.-]+)\/([\w.-]+)#([1-9]\d*)$/.exec(trimmed) ??
    /^(?:https?:\/\/(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i.exec(
      trimmed
    )
  return match ? `${match[1]}/${match[2]}#${match[3]}` : null
}

export const BOT_ITEM_DEFAULT_STALE_DAYS = 5

export const BOT_ITEM_DAY_MS = 24 * 60 * 60_000

/** Snoozed is derived, never a status: an open item whose wake time hasn't come. */
export function isBotItemSnoozed(
  item: Pick<BotItem, 'status' | 'snoozedUntil'>,
  now: number
): boolean {
  return isOpenBotItemStatus(item.status) && item.snoozedUntil !== null && item.snoozedUntil > now
}

/** What the row's age, its order and the stale clock count from: its last activity, or the time it
 *  came back from a snooze when that is later. */
export function botItemActivityAt(
  item: Pick<BotItem, 'lastActivityAt' | 'snoozedUntil'>,
  now: number
): number {
  return item.snoozedUntil !== null && item.snoozedUntil <= now
    ? Math.max(item.lastActivityAt, item.snoozedUntil)
    : item.lastActivityAt
}

type StaleItem = Pick<BotItem, 'status' | 'lastActivityAt' | 'snoozedUntil' | 'links'>

/**
 * Stale is derived, never a status: Planned, In progress, or Waiting with no open work (live
 * worker, active wait, or open/draft PR), untouched for the bot's stale days. `null` days: never.
 * Needs you and snoozed items are never stale.
 */
export function isBotItemStale(item: StaleItem, staleDays: number | null, now: number): boolean {
  return (
    staleDays !== null &&
    !isBotItemSnoozed(item, now) &&
    (item.status === 'planned' || item.status === 'working' || item.status === 'waiting') &&
    now - botItemActivityAt(item, now) >= staleDays * BOT_ITEM_DAY_MS &&
    !botItemHasOpenWork(item)
  )
}

/** Whole days since last activity (at least 1) when stale, else null. */
export function botItemStaleAgeDays(
  item: StaleItem,
  staleDays: number | null,
  now: number
): number | null {
  return isBotItemStale(item, staleDays, now)
    ? Math.max(1, Math.floor((now - botItemActivityAt(item, now)) / BOT_ITEM_DAY_MS))
    : null
}
