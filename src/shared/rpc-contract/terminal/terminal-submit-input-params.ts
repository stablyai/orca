import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

/** A terminal by its handle, or by its PTY for the host's own window, which holds no handle. */
export const TerminalSubmitInput = lazyZodSchema(() =>
  z.union([
    z.object({ terminal: requiredString('Missing terminal handle') }),
    z.object({ ptyId: requiredString('Missing PTY id') })
  ])
)
