import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionsParams } from './structured-agent-session-params'

/** `path` is absolute on the chat's host. */
export const ShowFileParams = lazyZodSchema(() =>
  OptionsParams.extend({ path: z.string().min(1).max(4096) }).strict()
)
