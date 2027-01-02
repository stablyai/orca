// What Orca tells a bot about a workspace it receives at creation: the same take-over payload the
// Hand to bot dialog sends, built from the freshly created worktree.
import type { BotTakeOver } from './bot-take-over'

export type CreatedWorktreeTakeOverInput = {
  id: string
  name: string
  /** The project's display name, as the sidebar shows it. */
  project?: string
  /** The paired computer it runs on, by the name the owner sees; absent on this computer. */
  computer?: string
  environment?: string
  /** Agent labels the new workspace starts with; empty for a blank workspace. */
  agents?: string[]
}

export function createdWorktreeTakeOver(input: CreatedWorktreeTakeOverInput): BotTakeOver {
  return {
    workspace: {
      id: input.id,
      name: input.name,
      ...(input.project ? { project: input.project } : {}),
      ...(input.computer ? { computer: input.computer } : {}),
      ...(input.environment ? { environment: input.environment } : {})
    },
    agents: input.agents ?? []
  }
}
