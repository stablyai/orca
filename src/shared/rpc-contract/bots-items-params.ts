import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  BOT_ITEM_COMMENT_FILE_MAX_COUNT,
  BOT_ITEM_LIMITS,
  BOT_ITEM_METADATA_FIELDS,
  BOT_ITEM_STATUSES
} from '../bots/items/bot-items'
import { BOT_ITEM_ACTIVITY_MARKS_PER_CALL } from '../bots/items/bot-item-activity-marks'
import { BotItemAskSchema } from '../bots/items/bot-item-ask'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../agent-session/agent-session-attachments'
import {
  MAX_SKILL_REFS,
  SendSkillRef
} from './structured-agent-session/structured-agent-session-message-params'
import {
  OptionalBoolean,
  OptionalPlainString,
  OptionalPositiveInt,
  OptionalString,
  requiredString
} from './rpc-param-primitives'

// `orca bot item`: run from a bot's chat, the bot and chat are the caller's; `item` is the number the
// CLI shows, or the item's uid.

const Caller = { callerSessionId: OptionalString, retryRequest: OptionalString }
const Item = requiredString('Name the item by its number.')
/** `--file`: absolute paths on the bot's host, copied into the item chat's attachment store. */
const Files = lazyZodSchema(() =>
  z
    .array(z.string().min(1).max(4096))
    .max(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT + BOT_ITEM_COMMENT_FILE_MAX_COUNT)
    .optional()
)

export const BotItemsAdd = lazyZodSchema(() =>
  z.object({
    ...Caller,
    title: requiredString('Missing --title'),
    description: OptionalString,
    doneMeans: OptionalString,
    status: z.enum(['planned', 'working']).optional(),
    links: z.array(z.string()).optional(),
    /** `--for bot:<name>`: the item is made for that bot, through its request mail. */
    forBot: OptionalString,
    /** With `--for`, that bot's chat; alone, another chat of the caller's bot. */
    chat: OptionalString
  })
)

export const BotItemsSet = lazyZodSchema(() =>
  z.object({
    ...Caller,
    item: Item,
    /** The item version that informed this write. Older hosts drop this field. */
    expectedVersion: z.number().int().positive().optional(),
    title: OptionalString,
    description: OptionalPlainString,
    doneMeans: OptionalPlainString,
    status: z.enum(BOT_ITEM_STATUSES).optional(),
    note: OptionalString,
    /** With `--status canceled`, or `--status done --force`. */
    reason: OptionalString,
    force: OptionalBoolean,
    /** With any `--status`, written as a comment. With `ask`, a readable copy of it that this host does not keep. */
    comment: OptionalString,
    /** With needs-you: the comment's body (`--comment`), its question lines (`--ask`) and quick replies (`--option`). */
    ask: BotItemAskSchema.optional(),
    /** Attached to the comment `comment` or `ask` writes. */
    files: Files
  })
)

export const BotItemsComment = lazyZodSchema(() =>
  z
    .object({
      ...Caller,
      item: Item,
      text: z.string(),
      files: Files
    })
    .refine((value) => value.text.trim() || value.files?.length, 'Missing --text or --file')
)

export const BotItemsDone = lazyZodSchema(() =>
  z.object({
    ...Caller,
    item: Item,
    note: OptionalString,
    force: OptionalBoolean,
    reason: OptionalString
  })
)

export const BotItemsCancel = lazyZodSchema(() =>
  z.object({
    ...Caller,
    item: Item,
    reason: requiredString("Canceling needs a reason: --reason '...'"),
    force: OptionalBoolean
  })
)

export const BotItemsLink = lazyZodSchema(() =>
  z.object({
    ...Caller,
    item: Item,
    refs: z
      .array(z.string())
      .min(1, 'Name what to link: dispatch:<id>, pr:<owner/repo#n>, a URL or a path'),
    /** Only checks this caller may link to the item, writing nothing. */
    check: z.boolean().optional()
  })
)

export const BotItemsReassign = lazyZodSchema(() =>
  z.object({
    ...Caller,
    item: Item,
    to: requiredString('Missing --to (use bot:<name> or owner).'),
    chat: OptionalString,
    note: OptionalString,
    expectedVersion: z.number().int().positive().optional()
  })
)

export const BotItemsList = lazyZodSchema(() =>
  z.object({
    callerSessionId: OptionalString,
    botId: OptionalString,
    statuses: z.array(z.enum(BOT_ITEM_STATUSES)).optional(),
    all: OptionalBoolean,
    chat: OptionalString,
    here: OptionalBoolean,
    /** Only items linking this PR, URL or file (a PR URL and `owner/repo#n` match). */
    link: OptionalString,
    /** The full path of a file `link`, from its caller's folder. */
    linkPath: OptionalString,
    /** Every person's items, not only those of whom the calling chat is for. */
    everyone: OptionalBoolean,
    limit: OptionalPositiveInt,
    cursor: OptionalString
  })
)

export const BotItemsShow = lazyZodSchema(() =>
  z.object({
    callerSessionId: OptionalString,
    botId: OptionalString,
    item: Item,
    after: OptionalString,
    limit: OptionalPositiveInt
  })
)

export const BotItemsMetadata = lazyZodSchema(() =>
  z.strictObject({
    callerSessionId: OptionalString,
    bot: z.string().trim().min(1).optional(),
    numbers: z
      .array(z.number().int().positive())
      .min(1, '--ids needs at least one item number.')
      .max(BOT_ITEM_LIMITS.listPageMax)
      .refine((numbers) => new Set(numbers).size === numbers.length, '--ids contains duplicates.'),
    fields: z
      .array(z.enum(BOT_ITEM_METADATA_FIELDS))
      .min(1, '--fields needs at least one metadata field.')
      .refine((fields) => new Set(fields).size === fields.length, '--fields contains duplicates.')
  })
)

const Owner = {
  requestId: OptionalString,
  /** The bot whose items they are; a teammate's call names its shared bot. */
  botId: OptionalString
}

/** The owner's panel: one bot's own items, open ones all, closed ones by page. */
export const BotItemsOwnerList = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot'),
    /** Only this chat's items, counts included. */
    chatId: OptionalString,
    /** Only these chats' items, counts included; a host before it ignores it, so one chat goes as `chatId`. */
    chatIds: z.array(z.string().min(1)).max(BOT_ITEM_LIMITS.listChatsMax).optional(),
    /** Only one person's items, counts included: a teammate's account, or null for the owner's own. */
    person: z.string().min(1).nullable().optional(),
    /** Without `person`: everyone's, not the caller's default (a teammate's own), as `item list --everyone`. */
    everyone: OptionalBoolean,
    closedCursor: OptionalString,
    /** Each item without its description, done means and close note; its own read has them. A host
     *  before it ignores these three and answers whole. */
    summary: OptionalBoolean,
    /** With `closedCursor`: only that Closed page, not the open items again. */
    closedOnly: OptionalBoolean,
    /** Only Needs you items, without counts, closed items, or linked-work joins. */
    needsYouOnly: OptionalBoolean,
    /** How many Closed items this read returns (default one page): a list's loaded depth in one read. */
    closedLimit: z.number().int().min(1).max(BOT_ITEM_LIMITS.listPage).optional(),
    /** Only these items (those still in scope), with the counts: what a notice named as changed. */
    uids: z.array(z.string().min(1)).max(BOT_ITEM_LIMITS.listPageMax).optional()
  })
)

/** Events after `after`, oldest first; or with `newest`, the newest page before `before`. */
export const BotItemsOwnerShow = lazyZodSchema(() =>
  z.object({
    item: Item,
    /** The bot whose item it is; a teammate's call names its shared bot. */
    botId: OptionalString,
    after: OptionalString,
    newest: z.boolean().optional(),
    before: OptionalString,
    /** Return only the requested events page without item detail or linked-work joins; older hosts ignore it. */
    eventsOnly: OptionalBoolean
  })
)

/** `images`: committed chat-attachment store paths on the bot's host; files ride in `text` as `@path`.
 *  `requestId` only to a host advertising BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY. */
export const BotItemsOwnerComment = lazyZodSchema(() =>
  z
    .strictObject({
      ...Owner,
      item: Item,
      text: z.string(),
      images: z
        .array(z.string().min(1).max(4096))
        .max(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT, 'Comments take up to 20 images.')
        .optional(),
      /** The sender's id for this comment: a repeat returns the comment already made. */
      requestId: z.string().min(1).max(128).optional(),
      /** The question this comment answers (a quick reply): refused with `item_changed` if the agent has
       *  since asked another. Only to a host advertising BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY. */
      questionId: z.string().min(1).max(128).optional(),
      /** A comment of its own: it answers no question the agent waits on. Only to a host advertising
       *  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY. */
      plain: z.literal(true).optional(),
      /** Skills picked in the comment, each by its file on the bot's host. Only to a host advertising
       *  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY. */
      skills: z.array(SendSkillRef).min(1).max(MAX_SKILL_REFS).optional(),
      /** With `questionId`, the ask's lines (by index) this answer skips: they close unanswered. Only to a
       *  host advertising BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY. */
      skipped: z.array(z.number().int().min(0).max(99)).min(1).max(100).optional()
    })
    .refine((value) => value.text.trim() || value.images?.length, 'Missing text')
)

/** One status for one or many items; Cancel may carry a reason, Waiting needs a note, Needs you may
 *  carry a comment. Waiting and `note` only to a host advertising BOTS_ITEM_WAITING_CAPABILITY. */
export const BotItemsOwnerStatus = lazyZodSchema(() =>
  z.object({
    ...Owner,
    items: z.array(z.string().min(1)).min(1, 'Name the items').max(200),
    status: z.enum(BOT_ITEM_STATUSES),
    reason: OptionalString,
    comment: OptionalString,
    note: OptionalString
  })
)

/** Snooze items until `until` (epoch ms), or bring them back with null. Each item names the newest
 *  event by anyone but the owner that the owner's view showed: a later one refuses the snooze. */
export const BotItemsOwnerSnooze = lazyZodSchema(() =>
  z.object({
    ...Owner,
    items: z
      .array(z.object({ item: Item, othersLastEventId: requiredString('Missing event') }))
      .min(1, 'Name the items')
      .max(200),
    until: z.number().int().positive().nullable()
  })
)

export const BotItemsOwnerReassign = lazyZodSchema(() =>
  z.object({
    ...Owner,
    item: Item,
    assignee: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('bot'), botId: requiredString('Missing bot') }),
      z.object({ kind: z.literal('owner') })
    ]),
    note: OptionalString
  })
)

export const BotItemsOwnerOpened = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot'),
    /** Optional upper bound (the newest event the view showed), so unseen later events stay unread. */
    seenEventId: OptionalString
  })
)

const markSchema = () =>
  z
    .object({
      seen: z.number().int().positive().optional(),
      cleared: z.number().int().positive().optional(),
      unread: z.number().int().positive().optional()
    })
    .strict()

/** Activity's marks on the bot's items, by uid; null deletes one. The host keeps them for every device.
 *  `prune`: items whose marks a device thinks no longer decide anything; the host drops only what its own items
 *  say no longer does (`prunedBotItemActivityMark`), and never an item `marks` writes. Hosts advertising
 *  BOTS_ITEM_MARK_PRUNE_RUNTIME_CAPABILITY. */
export const BotItemsOwnerMark = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot'),
    marks: z
      .record(z.string().min(1).max(200), markSchema().nullable())
      .refine((marks) => Object.keys(marks).length <= BOT_ITEM_ACTIVITY_MARKS_PER_CALL, {
        message: 'too_many_marks'
      }),
    prune: z
      .array(z.string().min(1).max(200))
      .max(BOT_ITEM_ACTIVITY_MARKS_PER_CALL, 'too_many_marks')
      .optional(),
    /** Clears every item of the bot through this event (`e41`), never lowering the caller's own; hosts
     *  advertising BOTS_ITEM_CLEAR_CURSOR_RUNTIME_CAPABILITY. */
    clearedThrough: OptionalString
  })
)

export const BotItemChatOpenTarget = lazyZodSchema(() =>
  z.object({ item: Item, answerForBot: z.string().min(1).optional() })
)
export type BotItemChatOpenTargetResult = {
  sessionId?: string
  /** The live session the owner's answer goes to; absent while the host can't tell, and from older hosts. */
  answerSessionId?: string
}

export type BotItemsAddParams = z.infer<typeof BotItemsAdd>
export type BotItemsOwnerListParams = z.infer<typeof BotItemsOwnerList>
