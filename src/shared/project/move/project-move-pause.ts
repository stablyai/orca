import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PROJECT_MOVE_PAUSE_PROTOCOL = 1

export type ProjectMovePauseRequest = { requestId: string; protocol: 1 } & (
  | { phase: 'prepare'; worktreeIds: string[] }
  | { phase: 'persist'; successfulWorktreeIds: string[] }
  | { phase: 'release' }
)

/** Selecting a workspace wakes its terminals, and so its distro: `user-input` leaves that to the user. */
export type ProjectMoveResumeWhen = 'now' | 'user-input'

/** To every window: the move ended here, so these paused workspaces may be shown again. */
export type ProjectMovePauseMessage =
  | ProjectMovePauseRequest
  | { phase: 'resume'; worktreeIds: string[]; when: ProjectMoveResumeWhen }

const host = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('self') }),
    z.object({ kind: z.literal('environment'), environmentId: z.string().min(1) })
  ])
)

export const projectMovePauseResponseSchema = lazyZodSchema(() =>
  z.discriminatedUnion('phase', [
    z.object({
      requestId: z.string(),
      protocol: z.literal(PROJECT_MOVE_PAUSE_PROTOCOL),
      phase: z.literal('prepare'),
      targets: z.array(
        z.object({ worktreeId: z.string(), terminalHost: host, chatHosts: z.array(host) })
      )
    }),
    z.object({
      requestId: z.string(),
      protocol: z.literal(PROJECT_MOVE_PAUSE_PROTOCOL),
      phase: z.literal('persist')
    }),
    z.object({
      requestId: z.string(),
      protocol: z.literal(PROJECT_MOVE_PAUSE_PROTOCOL),
      phase: z.literal('error'),
      error: z.string()
    })
  ])
)

export type ProjectMovePauseResponse = z.infer<typeof projectMovePauseResponseSchema>
