import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

export const TerminalLaunchText = lazyZodSchema(() =>
  z
    .union([
      z.object({ terminal: requiredString('Missing terminal handle') }),
      z.object({ ptyId: requiredString('Missing PTY id') })
    ])
    .and(z.object({ text: z.string().min(1), submit: z.boolean() }))
)
