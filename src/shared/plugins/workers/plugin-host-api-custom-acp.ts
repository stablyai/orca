import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORKER_ONLY, spec } from './plugin-host-method-spec'

const customAcpCommandParams = lazyZodSchema(() =>
  z.strictObject({
    /** Omit to read the current command. Pass null to clear it. */
    command: z
      .string()
      .max(8 * 1024)
      .nullable()
      .optional()
  })
)
const customAcpCommandResult = lazyZodSchema(() => z.object({ command: z.string().nullable() }))

export const PLUGIN_CUSTOM_ACP_API = {
  'agent.configureCustomAcp': spec({
    summary:
      'Reads or changes the executable path used by Orca’s built-in Custom ACP agent. Omit `command` to read it, or pass null to clear it.',
    since: 10,
    scope: 'desktop',
    capability: 'agent:configure',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: customAcpCommandParams,
    result: customAcpCommandResult
  })
} as const
