import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_ITEM_ASK_LIMITS, OptionSchema as BotItemAskOptionSchema } from '../bots/bot-item-ask'
import { OWNER_INBOX_LIMITS } from '../owner-inbox/owner-inbox-entry'
import {
  OptionalBoolean,
  OptionalPlainString,
  OptionalString,
  requiredString
} from './rpc-param-primitives'

const entryId = (kind: 'question') => requiredString(`Name the ${kind} by its id.`)

/** A question's quick replies, one decision whose question is the title; checked as an ask's decision is. */
export const QuestionRepliesSchema = lazyZodSchema(() =>
  z
    .object({
      options: z
        .array(BotItemAskOptionSchema)
        .max(
          BOT_ITEM_ASK_LIMITS.options,
          `A decision takes up to ${BOT_ITEM_ASK_LIMITS.options} options.`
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
      'Each option of a decision needs its own label.'
    )
)

export type QuestionReplies = z.infer<typeof QuestionRepliesSchema>

const TitleLength = (what: string, detailFlag: string) =>
  z
    .string()
    .max(
      OWNER_INBOX_LIMITS.title,
      `The title is ${what}, up to ${OWNER_INBOX_LIMITS.title} characters; put the detail in ${detailFlag}.`
    )

const TextLength = (what: string) =>
  z
    .string()
    .max(
      OWNER_INBOX_LIMITS.body,
      `The ${what} is over ${OWNER_INBOX_LIMITS.body} characters; put the detail in a file and name it.`
    )
    .optional()

export const QuestionsAdd = lazyZodSchema(() =>
  z.object({
    title: requiredString('Missing --title').pipe(TitleLength('the question', '--context')),
    context: OptionalString.pipe(TextLength('context')),
    // The quick replies; the question they answer is the title.
    ask: QuestionRepliesSchema.optional()
  })
)

// An update names only what changes; `ask` replaces all the quick replies.
export const QuestionsUpdate = lazyZodSchema(() =>
  z.object({
    id: entryId('question'),
    title: OptionalString.pipe(TitleLength('the question', '--context').optional()),
    // An empty context clears it.
    context: OptionalPlainString.pipe(TextLength('context')),
    ask: QuestionRepliesSchema.optional()
  })
)

export const QuestionsRemove = lazyZodSchema(() =>
  z.object({
    id: entryId('question'),
    note: OptionalString.pipe(
      z
        .string()
        .max(OWNER_INBOX_LIMITS.body, `The note is over ${OWNER_INBOX_LIMITS.body} characters.`)
        .optional()
    )
  })
)

export const QuestionsList = lazyZodSchema(() => z.object({ all: OptionalBoolean }))

const QuestionRevision = () =>
  z.number().int().min(1, 'Name the question revision you read, from its entry.')

export const InboxOwnerAnswer = lazyZodSchema(() =>
  z.object({
    id: entryId('question'),
    revision: QuestionRevision(),
    text: requiredString('An answer needs its text.').pipe(
      z.string().max(OWNER_INBOX_LIMITS.answer)
    )
  })
)

export const InboxOwnerDismiss = lazyZodSchema(() =>
  z.object({ id: entryId('question'), revision: QuestionRevision() })
)

export const InboxOwnerList = lazyZodSchema(() =>
  z.object({
    paneKey: OptionalString,
    orcaSessionId: OptionalString,
    worktreeId: OptionalString
  })
)
