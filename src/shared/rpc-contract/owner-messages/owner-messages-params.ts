import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OWNER_MESSAGE_KINDS, OWNER_MESSAGE_LIMITS } from '../../owner-messages/owner-message'
import { OptionalString, requiredString } from '../rpc-param-primitives'

const Kind = () => z.enum(OWNER_MESSAGE_KINDS)
// The calling orca process, so a hand-typed agent's call can be traced to that agent.
const CallerProcessId = () => z.number().int().positive().optional()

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
    ),
    callerProcessId: CallerProcessId()
  })
)

export const OwnerMessagesList = lazyZodSchema(() =>
  z.object({ kind: Kind(), callerProcessId: CallerProcessId() })
)

export const OwnerMessagesRemove = lazyZodSchema(() =>
  z.object({
    kind: Kind(),
    id: requiredString('Name the message by its id.'),
    callerProcessId: CallerProcessId()
  })
)

export const OwnerMessagesOwnerClear = lazyZodSchema(() =>
  z.object({ id: requiredString('Name the message by its id.') })
)
