import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString } from '../rpc-param-primitives'

export const TasksSourcesParams = lazyZodSchema(() =>
  z
    .object({
      repo: OptionalString,
      cwd: OptionalString
    })
    .optional()
)

export const TasksListParams = lazyZodSchema(() =>
  z
    .object({
      source: OptionalString,
      repo: OptionalString,
      cwd: OptionalString,
      query: OptionalString,
      state: z.enum(['open', 'closed', 'all']).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      allSources: z.boolean().optional(),
      timeoutMs: z.number().int().min(500).max(60_000).optional()
    })
    .optional()
)

export type TasksSourcesRequest = z.infer<typeof TasksSourcesParams>
export type TasksListRequest = z.infer<typeof TasksListParams>
