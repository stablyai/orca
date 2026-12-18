import * as z from 'zod'
import type { Repo } from '../repository/repo-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

// An unscoped true cannot prove which checkout the owner approved. Off needs no snapshot.
export const BotProjectAgentsMdSchema = lazyZodSchema(() =>
  z.union([
    z.literal(false),
    z.object({
      projectId: z.string().min(1).max(256),
      repoId: z.string().min(1),
      path: z.string().min(1),
      addedAt: z.number()
    })
  ])
)

type Choice = z.infer<typeof BotProjectAgentsMdSchema>

export function agentsMdBinding(projectId: string, repo: Repo) {
  return { projectId, repoId: repo.id, path: repo.path, addedAt: repo.addedAt }
}

export function matchesAgentsMdBinding(
  choice: Choice | undefined,
  binding: Choice | undefined
): boolean {
  return (
    !!choice &&
    !!binding &&
    choice.projectId === binding.projectId &&
    choice.repoId === binding.repoId &&
    choice.path === binding.path &&
    choice.addedAt === binding.addedAt
  )
}
