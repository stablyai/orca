import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const QuiboGithubRepositoriesSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      /** Most recently pushed first. */
      repositories: z.array(
        z.object({ fullName: z.string(), cloneUrl: z.string(), isPrivate: z.boolean() })
      ),
      /** GitHub has more than were read. */
      hasMore: z.boolean()
    }),
    z.object({ status: z.literal('not-installed') }),
    z.object({ status: z.literal('signed-out') }),
    z.object({ status: z.literal('unavailable') }),
    /** The computer does not have this call yet. */
    z.object({ status: z.literal('needs-update') })
  ])
)
export type QuiboGithubRepositories = z.infer<typeof QuiboGithubRepositoriesSchema>
