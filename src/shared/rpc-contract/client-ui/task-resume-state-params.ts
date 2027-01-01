import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

function guardResumeReset<T extends z.ZodObject>(schema: T) {
  return z.preprocess((value: z.input<T>) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return value
    }
    // An explicit {} resets the snapshot. Let ui.set drop unknown-only writes instead.
    let empty = true
    for (const key in value) {
      if (!Object.hasOwn(value, key)) {
        continue
      }
      if (Object.hasOwn(schema.shape, key)) {
        return value
      }
      empty = false
    }
    return empty ? value : undefined
  }, schema)
}

// Older strict hosts can drop the whole snapshot even for optional additions. Gate new writes there.
export const TaskResumeState = lazyZodSchema(() =>
  guardResumeReset(
    z.object({
      githubMode: z.enum(['items', 'project']).optional(),
      githubItemsPreset: z.string().nullable().optional(),
      githubItemsQuery: z.string().optional(),
      githubProjectHiddenFieldIdsByView: z.record(z.string(), z.array(z.string())).optional(),
      linearMode: z.enum(['issues', 'projects', 'views', 'in-orca']).optional(),
      linearPreset: z.enum(['assigned', 'created', 'all', 'completed']).optional(),
      linearQuery: z.string().optional(),
      linearContext: z
        .object({
          kind: z.enum(['project', 'view']),
          id: z.string(),
          workspaceId: z.string(),
          model: z.enum(['issue', 'project']).optional()
        })
        .optional(),
      jiraPreset: z.enum(['assigned', 'reported', 'all', 'done']).optional(),
      jiraQuery: z.string().optional()
    })
  )
)
