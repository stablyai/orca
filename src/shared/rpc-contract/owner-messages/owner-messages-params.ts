import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { toSafeDisplayLine } from '../../text/display-text-safety'
import { BOT_ITEM_ASK_LIMITS, OptionSchema } from '../../bots/items/bot-item-ask'
import {
  OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
  OWNER_MESSAGE_ARCHIVE_PAGE,
  OWNER_MESSAGE_KINDS,
  OWNER_MESSAGE_LIMITS
} from '../../owner-messages/owner-message'
import {
  OptionalBoolean,
  OptionalPlainString,
  OptionalString,
  requiredString
} from '../rpc-param-primitives'

const Kind = () => z.enum(OWNER_MESSAGE_KINDS)
const CallerProcessId = () => z.number().int().positive().optional()
const MessageId = () => requiredString('Name the message by its id.')

const Title = () =>
  z
    .string()
    .transform(toSafeDisplayLine)
    .pipe(
      z
        .string()
        .min(1, 'Missing --title')
        .max(
          OWNER_MESSAGE_LIMITS.title,
          `The title is over ${OWNER_MESSAGE_LIMITS.title} characters; put the detail in --body.`
        )
    )

const Body = (what: string) =>
  z
    .string()
    .transform((body) => body.replace(/\r\n?/g, '\n'))
    .pipe(
      z
        .string()
        .max(
          OWNER_MESSAGE_LIMITS.body,
          `The ${what} is over ${OWNER_MESSAGE_LIMITS.body} characters; put the detail in a file and name it.`
        )
    )
    .optional()

export const OwnerQuestionRepliesSchema = lazyZodSchema(() =>
  z
    .object({
      options: z
        .array(OptionSchema)
        .max(
          BOT_ITEM_ASK_LIMITS.options,
          `A question takes up to ${BOT_ITEM_ASK_LIMITS.options} options.`
        ),
      recommended: z.number().int().min(0).optional()
    })
    .refine(
      (replies) =>
        replies.recommended === undefined || replies.recommended < replies.options.length,
      'The recommended option is not one of its options.'
    )
    .refine(
      (replies) =>
        new Set(replies.options.map((option) => option.label)).size === replies.options.length,
      'Each option needs its own label.'
    )
)

export const OwnerMessagesAdd = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    title: requiredString('Missing --title').pipe(Title()),
    body: OptionalString.pipe(Body('body')),
    replies: OwnerQuestionRepliesSchema.optional(),
    callerProcessId: CallerProcessId()
  })
)

export const OwnerMessagesUpdate = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    id: MessageId(),
    title: OptionalString.pipe(Title().optional()),
    body: OptionalPlainString.pipe(Body('body')),
    replies: OwnerQuestionRepliesSchema.optional(),
    callerProcessId: CallerProcessId()
  })
)

export const OwnerMessagesList = lazyZodSchema(() =>
  z.object({ kind: Kind(), all: OptionalBoolean, callerProcessId: CallerProcessId() })
)

export const OwnerMessagesRemove = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    id: MessageId(),
    note: OptionalString.pipe(Body('note')),
    callerProcessId: CallerProcessId()
  })
)

const Revision = () => z.number().int().min(1, 'Name the revision you read, from its entry.')

export const OwnerMessagesOwnerClear = lazyZodSchema(() =>
  z.object({
    messages: z
      .array(z.object({ id: MessageId(), revision: Revision() }))
      .min(1)
      .max(OWNER_MESSAGE_LIMITS.clearBatch)
  })
)

export const OwnerMessagesOwnerAnswer = lazyZodSchema(() =>
  z.object({
    id: MessageId(),
    revision: Revision(),
    text: requiredString('An answer needs its text.').pipe(
      z.string().max(OWNER_MESSAGE_LIMITS.answer)
    )
  })
)

const Time = () => z.number().int().nonnegative()

export const OwnerMessagesOwnerArchive = lazyZodSchema(() =>
  z.object({
    limit: z.number().int().min(1).max(OWNER_MESSAGE_ARCHIVE_PAGE),
    before: z.object({ closedAt: Time(), id: MessageId() }).optional()
  })
)

export const OwnerMessagesOwnerArchiveBody = lazyZodSchema(() => z.object({ id: MessageId() }))

export const OwnerMessagesOwnerDeleteArchived = lazyZodSchema(() =>
  z.union([
    z.object({
      messages: z
        .array(z.object({ id: MessageId(), closedAt: Time() }))
        .min(1)
        .max(OWNER_MESSAGE_ARCHIVE_LIMIT_MAX)
    }),
    z.object({ worktreeId: z.string().nullable(), closedAtMost: Time() })
  ])
)
