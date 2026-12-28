import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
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
const MessageId = () => requiredString('Name the message by its id.')

const Title = () =>
  z
    .string()
    .max(
      OWNER_MESSAGE_LIMITS.title,
      `The title is over ${OWNER_MESSAGE_LIMITS.title} characters; put the detail in --body.`
    )

const Body = (what: string) =>
  z
    .string()
    .max(
      OWNER_MESSAGE_LIMITS.body,
      `The ${what} is over ${OWNER_MESSAGE_LIMITS.body} characters; put the detail in a file and name it.`
    )
    .optional()

/** A question's quick replies, one decision whose question is the title; checked as an ask's decision is. */
export const OwnerQuestionRepliesSchema = lazyZodSchema(() =>
  z
    .object({
      options: z
        .array(OptionSchema)
        .max(
          BOT_ITEM_ASK_LIMITS.options,
          `A question takes up to ${BOT_ITEM_ASK_LIMITS.options} options.`
        ),
      /** Index into `options`. */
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

// The calling orca process, so a hand-typed agent's call can be traced to that agent.
const CallerProcessId = () => z.number().int().positive().optional()

export const OwnerMessagesAdd = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    title: requiredString('Missing --title').pipe(Title()),
    body: OptionalString.pipe(Body('body')),
    // Only a question takes quick replies.
    replies: OwnerQuestionRepliesSchema.optional(),
    callerProcessId: CallerProcessId()
  })
)

// An update names only what changes; `replies` replaces them all.
export const OwnerMessagesUpdate = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    id: MessageId(),
    title: OptionalString.pipe(Title().optional()),
    // An empty body clears it.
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

const QuestionRevision = () =>
  z.number().int().min(1, 'Name the question revision you read, from its entry.')

export const OwnerMessagesOwnerClear = lazyZodSchema(() =>
  z.object({ id: MessageId(), revision: QuestionRevision().optional() })
)

export const OwnerMessagesOwnerAnswer = lazyZodSchema(() =>
  z.object({
    id: MessageId(),
    revision: QuestionRevision(),
    text: requiredString('An answer needs its text.').pipe(
      z.string().max(OWNER_MESSAGE_LIMITS.answer)
    )
  })
)

const Time = () => z.number().int().nonnegative()

export const OwnerMessagesOwnerArchive = lazyZodSchema(() =>
  z.object({
    limit: z.number().int().min(1).max(OWNER_MESSAGE_ARCHIVE_PAGE),
    before: z
      .object({ closedAt: Time(), id: requiredString('Name the message by its id.') })
      .optional()
  })
)

export const OwnerMessagesOwnerArchiveBody = lazyZodSchema(() =>
  z.object({ id: requiredString('Name the message by its id.') })
)

/** These messages, or every one of a source closed by `closedAtMost`, the newest its count included. */
export const OwnerMessagesOwnerDeleteArchived = lazyZodSchema(() =>
  z.union([
    z.object({
      ids: z
        .array(requiredString('Name each message by its id.'))
        .min(1)
        .max(OWNER_MESSAGE_ARCHIVE_LIMIT_MAX)
    }),
    z.object({ worktreeId: z.string().nullable(), closedAtMost: Time() })
  ])
)
