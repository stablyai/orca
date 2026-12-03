import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  commanderAccount,
  commanderRecurringAnswerChange,
  commanderMemoryIndexQuery,
  commanderMemoryId,
  commanderMemoryRevision,
  commanderMemoryWrite
} from '../commander/memory-contract'

export const CommanderPhoneRecurringAnswersParams = lazyZodSchema(() =>
  z.strictObject({
    account: commanderAccount,
    change: commanderRecurringAnswerChange.optional()
  })
)

export const CommanderPhoneListParams = lazyZodSchema(() =>
  z
    .object({
      account: commanderAccount,
      handoffsOnly: z.boolean().optional(),
      after: commanderMemoryIndexQuery.shape.after,
      order: commanderMemoryIndexQuery.shape.order,
      q: commanderMemoryIndexQuery.shape.q,
      includeDeleted: z.boolean().optional(),
      projectId: z.string().max(256).optional()
    })
    .strict()
)

export const CommanderPhoneReadParams = lazyZodSchema(() =>
  z
    .object({
      account: commanderAccount,
      pageId: commanderMemoryId,
      version: z
        .number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER - 1)
        .optional(),
      beforeVersion: z.number().int().positive().optional()
    })
    .strict()
)

export const CommanderPhoneSaveParams = lazyZodSchema(() =>
  z.object({ account: commanderAccount, write: commanderMemoryWrite }).strict()
)

export const commanderPhoneSummary = lazyZodSchema(() =>
  commanderMemoryRevision
    .omit({
      body: true,
      links: true,
      createdBy: true
    })
    .extend({ recurringQuestion: z.string().optional() })
)

export const commanderPhoneStatus = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.object({
      state: z.literal('enabled'),
      account: commanderAccount,
      handoffs: z.literal(true).optional(),
      handoffSearch: z.literal(true).optional()
    }),
    z.object({ state: z.enum(['signed-out', 'disabled']) })
  ])
)

export const commanderPhonePages = lazyZodSchema(() =>
  z.object({
    pages: z.array(commanderPhoneSummary),
    projects: z.array(z.string()),
    next: z.string().nullable()
  })
)

export const commanderPhonePage = lazyZodSchema(() =>
  z.object({
    page: commanderMemoryRevision,
    selectedRevision: commanderMemoryRevision.optional(),
    history: z.array(commanderPhoneSummary),
    nextBeforeVersion: z.number().nullable()
  })
)
