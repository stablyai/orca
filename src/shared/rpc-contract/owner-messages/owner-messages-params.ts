import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { toSafeDisplayLine } from '../../text/display-text-safety'
import { OWNER_MESSAGE_KINDS, OWNER_MESSAGE_LIMITS } from '../../owner-messages/owner-message'
import { OptionalString, requiredString } from '../rpc-param-primitives'

const Kind = () => z.enum(OWNER_MESSAGE_KINDS)
const CallerProcessId = () => z.number().int().positive().optional()
const MessageId = () => requiredString('Name the message by its id.')

export const OwnerMessagesAdd = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    title: requiredString('Missing --title').pipe(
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
    ),
    body: OptionalString.pipe(
      z
        .string()
        .transform((body) => body.replace(/\r\n?/g, '\n'))
        .pipe(
          z
            .string()
            .max(
              OWNER_MESSAGE_LIMITS.body,
              `The body is over ${OWNER_MESSAGE_LIMITS.body} characters; put the detail in a file and name it.`
            )
        )
        .optional()
    ),
    callerProcessId: CallerProcessId()
  })
)

export const OwnerMessagesList = lazyZodSchema(() =>
  z.object({ kind: Kind(), callerProcessId: CallerProcessId() })
)

export const OwnerMessagesRemove = lazyZodSchema(() =>
  z.object({ kind: Kind(), id: MessageId(), callerProcessId: CallerProcessId() })
)

export const OwnerMessagesOwnerClear = lazyZodSchema(() =>
  z.object({
    messages: z
      .array(z.object({ id: MessageId() }))
      .min(1)
      .max(OWNER_MESSAGE_LIMITS.clearBatch)
  })
)
