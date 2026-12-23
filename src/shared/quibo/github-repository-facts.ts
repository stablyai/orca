import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const QuiboGithubRepositoryFactsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      description: z.string().nullable(),
      openPullRequests: z.number(),
      /** Open ones with a review request; null when there are too many to tell. */
      reviewRequested: z.number().nullable()
    }),
    z.object({ status: z.literal('not-installed') }),
    z.object({ status: z.literal('signed-out') }),
    /** Missing, or private and not visible to this login. */
    z.object({ status: z.literal('not-found') }),
    z.object({ status: z.literal('unavailable') }),
    /** The computer does not have this call yet. */
    z.object({ status: z.literal('needs-update') })
  ])
)
export type QuiboGithubRepositoryFacts = z.infer<typeof QuiboGithubRepositoryFactsSchema>
