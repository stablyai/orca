import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'

// One pane by handle, or every sleeping and not-started pane (in one workspace with `worktree`).
export const TerminalWake = lazyZodSchema(() =>
  z
    .object({
      terminal: requiredString('Missing terminal handle').pipe(z.string().max(256)).optional(),
      all: z.literal(true).optional(),
      worktree: OptionalString
    })
    .refine((params) => (params.terminal === undefined) !== (params.all === undefined), {
      message: 'Pass --terminal <handle> or --all'
    })
)
