import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** GitHub's page for the code, in any browser. Fixed here, so that no other computer names the page. */
export const GITHUB_CODE_PAGE = 'https://github.com/login/device'

/** A code the person types on that page, to connect an account to a bot. */
export const BotGitHubConnectStart = lazyZodSchema(() =>
  z.object({
    connectId: z.string(),
    userCode: z.string(),
    /** From now: the clocks of a phone and its computer differ. An older host leaves it out. */
    expiresInMs: z.number().optional()
  })
)
export type BotGitHubConnectStart = z.infer<typeof BotGitHubConnectStart>

/** `signed-in`: nothing is connected until the person says yes to that account. */
export const BotGitHubConnectState = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('waiting') }),
    z.object({ kind: z.literal('signed-in'), login: z.string() }),
    /** Only after the yes, for whoever lost its answer. */
    z.object({ kind: z.literal('connected') }),
    z.object({
      kind: z.literal('ended'),
      reason: z.enum(['expired', 'denied', 'failed', 'notSaved']).catch('failed')
    })
  ])
)
export type BotGitHubConnectState = z.infer<typeof BotGitHubConnectState>

/** `expired` also where the sign-in was replaced or is no longer allowed, as above. */
export const BotGitHubConnectUsed = lazyZodSchema(() =>
  z.object({
    connected: z.boolean(),
    reason: z.enum(['expired', 'notSaved']).optional().catch(undefined)
  })
)
export type BotGitHubConnectUsed = z.infer<typeof BotGitHubConnectUsed>
