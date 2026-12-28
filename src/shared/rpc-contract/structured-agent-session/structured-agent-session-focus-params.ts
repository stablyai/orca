import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionsParams } from './structured-agent-session-params'

// `navigation` as `terminal.focus` takes it: a paired caller moves Orca's window only with `host`.
export const FocusParams = lazyZodSchema(() =>
  OptionsParams.extend({ navigation: z.enum(['caller', 'host']).optional() }).strict()
)
