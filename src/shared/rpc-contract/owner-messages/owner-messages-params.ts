import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
  OWNER_MESSAGE_ARCHIVE_PAGE,
  OWNER_MESSAGE_KINDS,
  OWNER_MESSAGE_LIMITS
} from '../../owner-messages/owner-message'
import { OptionalString, requiredString } from '../rpc-param-primitives'

const Kind = () => z.enum(OWNER_MESSAGE_KINDS)

export const OwnerMessagesAdd = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    title: requiredString('Missing --title').pipe(
      z
        .string()
        .max(
          OWNER_MESSAGE_LIMITS.title,
          `The title is over ${OWNER_MESSAGE_LIMITS.title} characters; put the detail in --body.`
        )
    ),
    body: OptionalString.pipe(
      z
        .string()
        .max(
          OWNER_MESSAGE_LIMITS.body,
          `The body is over ${OWNER_MESSAGE_LIMITS.body} characters; put the detail in a file and name it.`
        )
        .optional()
    )
  })
)

export const OwnerMessagesList = lazyZodSchema(() => z.object({ kind: Kind() }))

export const OwnerMessagesRemove = lazyZodSchema(() =>
  z.object({ kind: Kind(), id: requiredString('Name the message by its id.') })
)

export const OwnerMessagesOwnerClear = lazyZodSchema(() =>
  z.object({ id: requiredString('Name the message by its id.') })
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
