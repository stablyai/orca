import { z } from 'zod'
import type { GitHubWorkItem } from '../github/work-items/work-item-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export type QuiboOwnPullRequest = Omit<GitHubWorkItem, 'repoId'>

const PullRequestSchema = lazyZodSchema(() =>
  z.object({
    type: z.literal('pr'),
    number: z.number(),
    title: z.string(),
    state: z.enum(['open', 'closed', 'merged', 'draft']),
    url: z.string(),
    updatedAt: z.string()
  })
)

/** Pull requests of a fork's own repository, not of the one it was forked from. */
export const QuiboOwnPullRequestsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      items: z.array(
        z.custom<QuiboOwnPullRequest>((value) => PullRequestSchema.safeParse(value).success)
      )
    }),
    z.object({ status: z.literal('not-installed') }),
    z.object({ status: z.literal('signed-out') }),
    z.object({ status: z.literal('unavailable') }),
    /** The computer does not have this call yet. */
    z.object({ status: z.literal('needs-update') })
  ])
)
export type QuiboOwnPullRequests = z.infer<typeof QuiboOwnPullRequestsSchema>
