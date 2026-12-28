import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { TerminalHandle } from './terminal-handle-params'

/** `attention: null` takes the mark back. */
export const TerminalSetUserAttention = lazyZodSchema(() =>
  TerminalHandle.extend({
    attention: z.object({ label: z.string().max(4096).optional() }).nullable()
  })
)
