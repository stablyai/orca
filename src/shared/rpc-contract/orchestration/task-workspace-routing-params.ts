import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const TaskWorkspaceRouting = lazyZodSchema(() =>
  z.object({
    scope: z.enum(['folder', 'repo']),
    delivery: z.string().trim().min(1).max(256),
    reference: z.string().trim().min(1).max(4096).optional(),
    group: z.string().trim().min(1).max(512).optional(),
    folder: z.string().trim().min(1).max(512).optional()
  })
)

export type TaskWorkspaceRoutingInput = z.infer<typeof TaskWorkspaceRouting>

export const TaskWorkspacePlacementSchema = lazyZodSchema(() => {
  const folderSelector = z.templateLiteral(['folder:', z.string().min(1)])
  return z.object({
    group: z.object({
      id: z.string(),
      name: z.string(),
      hostId: z.union([
        z.literal('local'),
        z.templateLiteral(['ssh:', z.string().min(1)]),
        z.templateLiteral(['runtime:', z.string().min(1)])
      ])
    }),
    folder: z.object({ selector: folderSelector, name: z.string() }),
    workspace: z.discriminatedUnion('kind', [
      z.object({
        kind: z.enum(['folder', 'worktree']),
        selector: z.string(),
        name: z.string(),
        repoId: z.string().optional()
      }),
      z.object({
        kind: z.literal('new-child'),
        parent: folderSelector,
        repoId: z.string(),
        repoName: z.string()
      })
    ])
  })
})

export type TaskWorkspacePlacement = z.infer<typeof TaskWorkspacePlacementSchema>

export type TaskWorkspacePlan = TaskWorkspacePlacement &
  (
    | { action: 'start' }
    | { action: 'continue'; dispatchId: string; state: string; lastError?: string }
  )
