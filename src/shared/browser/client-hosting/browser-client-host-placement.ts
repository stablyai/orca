import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// 'client' is the person moving one page here: it skips the global setting, never the server's capabilities.
export const BrowserClientHostPlacementPreference = lazyZodSchema(() =>
  z.enum(['auto', 'server', 'client'])
)
export type BrowserClientHostPlacementPreference = z.infer<
  typeof BrowserClientHostPlacementPreference
>

/** Whose computer a client-hosted page browses for: one of this user's own, or a teammate's host. */
export type BrowserClientHostViewer = 'own-computer' | 'teammate'

/** Main → renderers whenever an environment's client host records or releases its viewer. */
export const BROWSER_CLIENT_HOST_VIEWER_CHANGED_CHANNEL =
  'runtimeEnvironments:browserClientHostViewerChanged'
export type BrowserClientHostViewerChangedEvent = {
  environmentId: string
  viewer: BrowserClientHostViewer | null
}

/** Main → renderers when an environment's client host ends in failure; a host released idle or closed on purpose sends none. */
export const BROWSER_CLIENT_HOST_LOST_CHANNEL = 'runtimeEnvironments:browserClientHostLost'
export type BrowserClientHostLostEvent = { environmentId: string }

export const BrowserClientHostPlacementPreparationRequest = lazyZodSchema(() =>
  z.object({
    selector: z.string().min(1),
    expectedPairingRevision: z.number().finite().optional(),
    preference: BrowserClientHostPlacementPreference.default('auto'),
    /** Fail on an unanswered status probe; without it that answers server placement. */
    requireStatus: z.boolean().optional(),
    /** A tab is being opened: check an unanswered host once more, and never place it on a host without a browser. */
    openingTab: z.boolean().optional(),
    /** Settings next-tab check: when local hosting is off and the host does not answer, keep server placement if it could stream. */
    nextTab: z.boolean().optional()
  })
)

export type BrowserClientHostPlacementPreparationRequest = z.input<
  typeof BrowserClientHostPlacementPreparationRequest
>

export const BrowserPageCreationPlacement = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('server') }),
    z.object({
      kind: z.literal('client'),
      browserHostClientId: z.string().min(1).max(256)
    }),
    // The window of the desktop that takes the call, on that computer's network. Older hosts refuse it.
    z.object({
      kind: z.literal('thisDevice'),
      /** The caller's \\wsl.localhost folder, when no workspace of this runtime contains it. A workspace on
       * its WSL host that does goes before `worktree`, the caller's own. */
      wslFolder: z.string().min(1).max(4096).optional()
    })
  ])
)

export type BrowserPageCreationPlacement = z.infer<typeof BrowserPageCreationPlacement>
