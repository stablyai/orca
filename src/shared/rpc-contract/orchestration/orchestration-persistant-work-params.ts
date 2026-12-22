import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'

export const PersistantWorkCreateParams = lazyZodSchema(() =>
  z.object({
    project: OptionalString,
    sessionId: OptionalString,
    title: requiredString('Missing title'),
    objective: OptionalString,
    acceptance: OptionalString,
    authority: OptionalString
  })
)

export const PersistantWorkGetParams = lazyZodSchema(() =>
  z.object({ workId: OptionalString, sessionId: OptionalString }).superRefine((value, ctx) => {
    if (!value.workId && !value.sessionId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Missing workId or sessionId' })
    }
    if (value.workId && value.sessionId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use workId or sessionId, not both' })
    }
  })
)

export const PersistantWorkListParams = lazyZodSchema(() => z.object({ project: OptionalString }))

export const PersistantWorkUpdateParams = lazyZodSchema(() =>
  z.object({
    workId: requiredString('Missing workId'),
    expectedRevision: z.number().int().nonnegative(),
    project: OptionalString,
    title: OptionalString,
    objective: OptionalString,
    acceptance: OptionalString,
    authority: OptionalString,
    state: z
      .enum([
        'proposed',
        'active',
        'blocked',
        'review',
        'completed',
        'failed',
        'paused',
        'archived'
      ])
      .optional()
  })
)

export const PersistantWorkBoardParams = lazyZodSchema(() => z.object({}).optional())

export const PersistantWorkBindSessionParams = lazyZodSchema(() =>
  z.object({
    workId: requiredString('Missing workId'),
    sessionId: requiredString('Missing sessionId')
  })
)
