import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { toSafeDisplayLine } from '../../text/display-text-safety'
import { OWNER_MESSAGE_KINDS, OWNER_MESSAGE_LIMITS } from '../../owner-messages/owner-message'
import { requiredString } from '../rpc-param-primitives'

const { title, body, clearBatch } = OWNER_MESSAGE_LIMITS
const Kind = () => z.enum(OWNER_MESSAGE_KINDS)
const MessageId = () => requiredString('Name the message by its id.')

export const OwnerMessagesAdd = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    title: z
      .string({ error: 'Missing --title' })
      .transform(toSafeDisplayLine)
      .pipe(
        z
          .string()
          .min(1, 'Missing --title')
          .max(title, `The title is over ${title} characters; put the detail in --body.`)
      ),
    body: z
      .string()
      .transform((text) => text.replace(/\r\n?/g, '\n'))
      .pipe(
        z
          .string()
          .max(body, `The body is over ${body} characters; put the detail in a file and name it.`)
      )
      .optional()
  })
)

export const OwnerMessagesList = lazyZodSchema(() => z.object({ kind: Kind() }))

export const OwnerMessagesRemove = lazyZodSchema(() => z.object({ kind: Kind(), id: MessageId() }))

export const OwnerMessagesOwnerClear = lazyZodSchema(() =>
  z.object({
    messages: z
      .array(z.object({ id: MessageId() }))
      .min(1)
      .max(clearBatch)
  })
)
