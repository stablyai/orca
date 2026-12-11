import * as z from 'zod'
import { isAgentSessionSurfaceTabId } from '../../agent-session/view/agent-session-surface-tab-id'
import { Identifier } from './structured-agent-session-identifiers'

/** `agentSession.create`'s tab fields. Strict payload: each is sent only to a host advertising its
 *  capability (`agentSession.create.tab-id.v1`, `agentSession.create.tab-placement.v1`). Built on
 *  first parse by the lazy create schema rather than at module load. */
export const createTabFields = () => ({
  tabId: z.string().refine(isAgentSessionSurfaceTabId, 'Invalid chat tab ID').optional(),
  /** The host's own group and tab ids. */
  tabPlacement: z
    .object({
      groupId: Identifier('Invalid group id').optional(),
      afterTabId: Identifier('Invalid tab id').optional()
    })
    .strict()
    .optional(),
  /** A folder inside the workspace for the chat to run in; the host refuses one outside it. */
  launchDirectory: z.string().min(1).max(4096).optional()
})
