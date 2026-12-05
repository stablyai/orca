import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

function buildWindowClaimSchema() {
  const ProjectClaim = z.object({
    kind: z.literal('project'),
    hostId: z.string().min(1),
    repoId: z.string().min(1)
  })
  const WorkspaceClaim = z.object({
    kind: z.literal('workspace'),
    hostId: z.string().min(1),
    workspaceKey: z.string().min(1),
    instanceId: z.string().min(1).optional()
  })
  const GroupClaim = z.object({
    kind: z.literal('group'),
    hostId: z.string().min(1),
    workspaceKey: z.string().min(1),
    groupId: z.string().min(1)
  })
  const BotClaim = z.object({
    kind: z.literal('bot'),
    hostId: z.string().min(1),
    homeWorkspaceKey: z.string().min(1),
    botId: z.string().min(1)
  })
  return z.discriminatedUnion('kind', [ProjectClaim, WorkspaceClaim, GroupClaim, BotClaim])
}

// `window.claim` also takes one tab: it pops out into a tab window, or moves into a window of its workspace.
function buildClaimItemSchema() {
  const TabItem = z.object({
    kind: z.literal('tab'),
    hostId: z.string().min(1),
    workspaceKey: z.string().min(1),
    tabId: z.string().min(1)
  })
  return z.union([buildWindowClaimSchema(), TabItem])
}

export const WindowClaimParams = lazyZodSchema(() =>
  z.object({
    item: buildClaimItemSchema(),
    target: z.union([z.literal('new-window'), z.object({ windowKey: z.string().min(1) })]),
    cause: z.enum(['user', 'agent']).optional(),
    select: z.boolean().optional()
  })
)

export const WindowReleaseParams = lazyZodSchema(() =>
  z.object({
    windowKey: z.string().min(1),
    item: buildWindowClaimSchema().optional()
  })
)

export const WindowFocusParams = lazyZodSchema(() =>
  z.object({
    windowKey: z.string().min(1)
  })
)

export const WindowDestinationsParams = lazyZodSchema(() =>
  z.object({
    item: buildWindowClaimSchema()
  })
)

export const WindowMoveTabsParams = lazyZodSchema(() =>
  z.object({
    hostId: z.string().min(1),
    workspaceKey: z.string().min(1),
    tabIds: z.array(z.string().min(1)).min(1),
    target: z.object({ windowKey: z.string().min(1) })
  })
)
