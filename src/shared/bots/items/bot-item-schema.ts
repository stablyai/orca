// The parse a client applies to a host's bots.items.owner.list and .show, salvaging so a newer host's
// link, event or status drops one row, not the whole list.
import * as z from 'zod'
import {
  hostUnionArms,
  openEnum,
  salvagedOptional,
  salvagingArray
} from '../../validation/zod-salvage'
import {
  BOT_ITEM_STATUSES,
  parseBotItemEventId,
  type BotItem,
  type BotItemActor,
  type BotItemAssignee,
  type BotItemChatKind,
  type BotItemEvent,
  type BotItemEventKind,
  type BotItemLinkView,
  type BotItemPullRequest,
  type BotItemStatus,
  type BotItemWorkerState
} from './bot-items'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const WORKER_STATES = hostUnionArms<BotItemWorkerState>({
  working: true,
  completed: true,
  failed: true,
  stopped: true,
  unknown: true,
  missing: true
})

const CHAT_KINDS = hostUnionArms<BotItemChatKind>({
  home: true,
  chat: true,
  thread: true,
  automation: true
})

const EVENT_KINDS = hostUnionArms<BotItemEventKind>({
  made: true,
  edited: true,
  status: true,
  commented: true,
  linked: true,
  reassigned: true,
  snoozed: true,
  unsnoozed: true,
  wait_ended: true
})

const PR_STATES = hostUnionArms<Extract<BotItemPullRequest, { shown: true }>['state']>({
  open: true,
  draft: true,
  merged: true,
  closed: true
})

const statusSchema = lazyZodSchema(() => z.enum(BOT_ITEM_STATUSES))

const prSchema: z.ZodType<BotItemPullRequest, unknown> = lazyZodSchema(() =>
  z.union([
    z.looseObject({
      shown: z.literal(true),
      ref: z.string(),
      number: z.number(),
      url: z.string(),
      state: z.enum(PR_STATES),
      checks: z.string().nullable(),
      review: z.string().nullable(),
      title: salvagedOptional('title', z.string().nullable()),
      checkedAt: z.number().nullable(),
      worktreeId: salvagedOptional('worktreeId', z.string().nullable())
    }),
    z.looseObject({ shown: z.literal(false), reason: z.literal('server') })
  ])
)

const linkSchema: z.ZodType<BotItemLinkView, unknown> = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.looseObject({
      kind: z.literal('dispatch'),
      ref: z.string(),
      latest: z.string().nullable(),
      title: z.string().nullable(),
      // A newer worker state reads as unknown: never claimed as finished.
      state: openEnum(WORKER_STATES, 'unknown'),
      idle: salvagedOptional('idle', z.literal(true)),
      // Optional and salvaged so an older or newer host cannot drop dispatch rows.
      agent: salvagedOptional('agent', z.string()),
      host: z.string().nullable(),
      hostEnvironmentId: salvagedOptional('hostEnvironmentId', z.string().min(1)),
      startedAt: z.number().nullable(),
      settledAt: z.number().nullable(),
      report: z.looseObject({ subject: z.string(), body: z.string().nullable() }).nullable(),
      reason: salvagedOptional('reason', z.string().nullable()),
      pr: prSchema.nullable().catch(null)
    }),
    z.looseObject({ kind: z.literal('pr'), ref: z.string(), pr: prSchema.nullable().catch(null) }),
    z.looseObject({
      kind: z.literal('url'),
      ref: z.string(),
      issue: salvagedOptional(
        'issue',
        z.looseObject({ title: z.string(), state: z.enum(['open', 'closed']) })
      )
    }),
    z.looseObject({ kind: z.literal('file'), ref: z.string() }),
    z.looseObject({
      kind: z.literal('automation'),
      ref: z.string(),
      name: z.string().nullable(),
      active: z.boolean(),
      on: salvagedOptional(
        'on',
        z.array(
          z.looseObject({ source: z.string(), event: z.string(), subject: z.string().optional() })
        )
      ),
      wakesAt: salvagedOptional('wakesAt', z.number().finite().positive())
    })
  ])
)

const actorSchema: z.ZodType<BotItemActor, unknown> = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.looseObject({ kind: z.literal('bot'), botId: z.string(), chatId: z.string() }),
    z.looseObject({
      kind: z.literal('owner'),
      device: salvagedOptional('device', z.string()),
      person: salvagedOptional('person', z.looseObject({ accountId: z.string(), name: z.string() }))
    }),
    z.looseObject({ kind: z.literal('orca'), why: z.string() })
  ])
)

export const BotItemEventSchema: z.ZodType<BotItemEvent, unknown> = lazyZodSchema(() =>
  z.looseObject({
    id: z.string(),
    kind: z.enum(EVENT_KINDS),
    actor: actorSchema,
    data: z.record(z.string(), z.unknown()),
    at: z.number()
  })
)

export const BotItemSchema: z.ZodType<BotItem, unknown> = lazyZodSchema(() =>
  z.looseObject({
    uid: z.string(),
    number: z.number(),
    owner: z.looseObject({ botId: z.string(), name: z.string().nullable() }),
    assignee: salvagedOptional(
      'assignee',
      z.discriminatedUnion('kind', [
        z.looseObject({ kind: z.literal('bot'), botId: z.string(), name: z.string().nullable() }),
        z.looseObject({ kind: z.literal('owner') })
      ])
    ),
    title: z.string(),
    description: z.string().nullable(),
    descriptionSnippet: salvagedOptional('descriptionSnippet', z.string().nullable()),
    doneMeans: z.string().nullable(),
    status: statusSchema,
    chat: z.looseObject({
      id: z.string(),
      kind: openEnum(CHAT_KINDS, 'chat'),
      title: z.string().nullable(),
      wasHome: salvagedOptional('wasHome', z.boolean())
    }),
    madeBy: z
      .looseObject({ botId: z.string(), name: z.string().nullable(), chatId: z.string() })
      .nullable(),
    people: salvagedOptional(
      'people',
      z.array(z.looseObject({ accountId: z.string(), name: z.string() }))
    ),
    question: z
      .looseObject({
        eventId: z.string(),
        asked: salvagedOptional('asked', z.looseObject({ actor: actorSchema, at: z.number() })),
        text: z.string(),
        images: salvagedOptional(
          'images',
          salvagingArray(z.looseObject({ path: z.string(), name: z.string(), bytes: z.number() }))
        ),
        partiallyAnswered: salvagedOptional('partiallyAnswered', z.literal(true))
      })
      .nullable(),
    commentMail: salvagedOptional(
      'commentMail',
      z.looseObject({
        eventId: z.string(),
        sessionId: z.string(),
        read: z.literal(true).optional()
      })
    ),
    closeNote: z.string().nullable(),
    // Hosts before Waiting send none.
    wait: z.looseObject({ text: z.string(), at: z.number() }).nullable().catch(null),
    links: salvagingArray(linkSchema),
    version: z.number(),
    lastEventId: z.string(),
    othersLastEventId: z.string(),
    // Hosts before snoozing send none: not snoozed.
    snoozedUntil: z.number().nullable().catch(null),
    lastActivityAt: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
    closedAt: z.number().nullable()
  })
)

export type BotItemsListRead = {
  items: BotItem[]
  counts: Partial<Record<BotItemStatus, number>>
  /** The newest event the owner had seen when the tab was last opened. */
  seenEventId: string
  nextClosedCursor?: string
  workersTimedOut?: true
  unresolvedWorkerRefs?: string[]
  unresolvedPrRefs?: string[]
}

export const BotItemsListReadSchema: z.ZodType<BotItemsListRead, unknown> = lazyZodSchema(() =>
  z.looseObject({
    items: salvagingArray(BotItemSchema),
    counts: z.partialRecord(statusSchema, z.number()).catch({}),
    seenEventId: z.string(),
    nextClosedCursor: salvagedOptional('nextClosedCursor', z.string()),
    workersTimedOut: salvagedOptional('workersTimedOut', z.literal(true)),
    unresolvedWorkerRefs: salvagedOptional('unresolvedWorkerRefs', z.array(z.string())),
    unresolvedPrRefs: salvagedOptional('unresolvedPrRefs', z.array(z.string()))
  })
)

export type BotItemShowRead = {
  item: BotItem
  events: BotItemEvent[]
  nextCursor?: string
  earlierCursor?: string
  workersTimedOut?: true
}

export const BotItemShowReadSchema: z.ZodType<BotItemShowRead, unknown> = lazyZodSchema(() =>
  z.looseObject({
    item: BotItemSchema,
    events: salvagingArray(BotItemEventSchema),
    nextCursor: salvagedOptional('nextCursor', z.string()),
    earlierCursor: salvagedOptional('earlierCursor', z.string()),
    workersTimedOut: salvagedOptional('workersTimedOut', z.literal(true))
  })
)

/** An events-only continuation can include a change made after the item was read. */
export function botItemRefreshCursor(item: BotItem, added: readonly BotItemEvent[]): string | null {
  const newest = added.at(-1)?.id
  if (!newest) {
    return null
  }
  const eventId = parseBotItemEventId(newest)
  const snapshotId = parseBotItemEventId(item.lastEventId)
  return eventId !== null && snapshotId !== null && eventId > snapshotId ? newest : null
}

export type BotItemShowEventsRead = {
  item?: BotItem
  events: BotItemEvent[]
  nextCursor?: string
  earlierCursor?: string
}

/** Parses an `eventsOnly: true` show reply and accepts legacy hosts that ignore `eventsOnly` and include `item`. */
export const BotItemShowEventsReadSchema: z.ZodType<BotItemShowEventsRead, unknown> = lazyZodSchema(
  () =>
    z.looseObject({
      item: salvagedOptional('item', BotItemSchema),
      events: salvagingArray(BotItemEventSchema),
      nextCursor: salvagedOptional('nextCursor', z.string()),
      earlierCursor: salvagedOptional('earlierCursor', z.string())
    })
)

export function botItemEventAssignee(v: unknown): BotItemAssignee | null {
  if (!v || typeof v !== 'object' || !('kind' in v)) {
    return null
  }
  const id = 'botId' in v && typeof v.botId === 'string' ? v.botId : ''
  const name = 'name' in v && typeof v.name === 'string' && v.name.trim() ? v.name : null
  return v.kind === 'owner'
    ? { kind: 'owner' }
    : v.kind === 'bot'
      ? { kind: 'bot', botId: id, name }
      : null
}

export function isSameBotItemActorAssignee(a: BotItemActor, b: BotItemAssignee | null): boolean {
  return a.kind === 'owner'
    ? b?.kind === 'owner'
    : a.kind === 'bot' && b?.kind === 'bot' && b.botId === a.botId
}
