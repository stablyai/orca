import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const count = lazyZodSchema(() => z.number().int().nonnegative().max(1_000_000))
const wslAgentOutcome = lazyZodSchema(() =>
  z.enum([
    'installed',
    'partial',
    'not_installed',
    'parse',
    'read',
    'write',
    'race',
    'version',
    'error_without_code',
    'no_status'
  ])
)
export type WslHookAgentOutcome = z.infer<typeof wslAgentOutcome>
export const wslHookInstallSchema = lazyZodSchema(() =>
  z
    .object({
      result: z.enum(['installed', 'partial', 'failed']),
      reason: z
        .enum([
          'bundle_missing',
          'no_node',
          'relay_start',
          'connection_lost',
          'detection_failed',
          'installer_threw',
          'agent_failed'
        ])
        .optional(),
      installed_count: count,
      failed_count: count,
      claude: wslAgentOutcome.optional(),
      antigravity: wslAgentOutcome.optional(),
      codex: wslAgentOutcome.optional()
    })
    .strict()
)
export type WslHookInstallProps = z.infer<typeof wslHookInstallSchema>
