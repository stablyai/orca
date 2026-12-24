import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** A value a newer version changed reads as unknown. */
export const known = <T extends z.ZodType>(value: T) => value.nullable().catch(null)

/** Null is unknown, never "no" or 0. A field a newer engine changed reads as unknown too. */
export const QuiboTicketFactsSchema = lazyZodSchema(() =>
  z.object({
    sourceUrl: known(z.string()),
    branch: known(z.string()),
    prNumber: known(z.number().int().positive()),
    prUrl: known(z.string()),
    prState: known(z.enum(['open', 'draft', 'merged', 'closed'])),
    ciState: known(z.enum(['passing', 'failing', 'pending'])),
    ciUrl: known(z.string()),
    // Older engines do not send it.
    previewUrl: known(z.string()),
    ciFirstPassed: known(z.boolean()),
    reviewRounds: known(z.number().int().nonnegative()),
    mergedAt: known(z.string()),
    revertedBy: known(z.number().int().positive()),
    checkedAt: known(z.string())
  })
)

/** What reviewers decided and how many checks there are. Null is unknown. */
export const QuiboTicketPullRequestSchema = lazyZodSchema(() =>
  z.object({
    review: known(z.enum(['approved', 'changes', 'pending', 'none'])),
    checks: known(z.number().int().nonnegative())
  })
)

/** The workflow step the ticket is at. */
export const QuiboTicketPlaceSchema = lazyZodSchema(() =>
  z.object({
    index: z.number().int().nonnegative(),
    steps: z.array(
      z.object({ name: z.string(), kind: z.string().optional(), verdict: z.boolean().optional() })
    )
  })
)

/** The newest time an agent took the ticket. */
export const QuiboTicketLastRunSchema = lazyZodSchema(() =>
  z.object({ machineId: z.string(), claimedAt: z.string() })
)

/** What a listed ticket carries of the above. */
export const ticketFactFields = () => ({
  // Older engines and hosts do not send these. A null `lastRun` means no agent ever took it.
  facts: QuiboTicketFactsSchema.nullish().catch(null),
  pullRequest: QuiboTicketPullRequestSchema.nullish().catch(undefined),
  lastRun: QuiboTicketLastRunSchema.nullish().catch(undefined),
  place: QuiboTicketPlaceSchema.nullish().catch(undefined)
})
