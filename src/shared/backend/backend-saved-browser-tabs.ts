import { z } from 'zod'
import { normalizedExecutionHostIdSchema } from '../execution-host/execution-host-id-schema'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const savedBrowserTabsSchema = lazyZodSchema(() =>
  z.object({
    op: z.literal('savedBrowserTabs'),
    generation: z.number(),
    written: normalizedExecutionHostIdSchema.nullable(),
    hosts: z.array(
      z.object({
        hostId: normalizedExecutionHostIdSchema,
        tabs: z.array(
          z.object({
            id: z.string(),
            sessionProfileId: z.string().nullish(),
            sessionPartition: z.string().nullish()
          })
        ),
        pages: z.record(
          z.string(),
          z.array(
            z.object({
              id: z.string(),
              url: z.string(),
              title: z.string(),
              docLocation: z.boolean(),
              remoteBrowserPageId: z.boolean(),
              remoteBrowserPageClientHosted: z.boolean()
            })
          )
        )
      })
    )
  })
)

export type SavedBrowserTabs = z.infer<typeof savedBrowserTabsSchema>
