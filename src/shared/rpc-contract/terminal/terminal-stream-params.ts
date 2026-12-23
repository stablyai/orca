import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'
import { TerminalViewport } from './terminal-unary-params'

export const TerminalHandle = lazyZodSchema(() =>
  z.object({ terminal: requiredString('Missing terminal handle') })
)

export const TerminalResizeForClient = lazyZodSchema(() =>
  z.discriminatedUnion('mode', [
    z.object({
      terminal: requiredString('Missing terminal handle'),
      mode: z.literal('mobile-fit'),
      cols: z.number().finite().positive(),
      rows: z.number().finite().positive(),
      clientId: requiredString('Missing client ID')
    }),
    z.object({
      terminal: requiredString('Missing terminal handle'),
      mode: z.literal('restore'),
      clientId: requiredString('Missing client ID')
    })
  ])
)

export const TerminalSubscribe = lazyZodSchema(() =>
  TerminalHandle.extend({
    client: z
      .object({
        id: requiredString('Missing client ID'),
        type: z.enum(['mobile', 'desktop']).default('desktop')
      })
      .optional(),
    viewport: TerminalViewport.optional(),
    capabilities: z
      .object({
        terminalBinaryStream: z.literal(1).optional(),
        desktopViewportClaims: z.literal(1).optional(),
        mobileInputLeaseOnly: z.literal(1).optional(),
        writeUnavailable: z.literal(1).optional(),
        // Ask for credited output; the host echoes `outputAck: true` and a `streamToken` in `subscribed`.
        outputAck: z.literal(1).optional()
      })
      .optional(),
    /** Continue an ended stream: `units` is the Output text, in UTF-16 code units, the client applied from that
     * stream id after its snapshot (or its `resumed` reply), read once it stops applying that stream. The host
     * answers `resumed: true` and sends only what was missed, or a snapshot as usual. Each token resumes at
     * most once; older hosts strip this and snapshot. */
    resume: z
      .object({
        streamToken: requiredString('Missing stream token'),
        units: z.number().int().nonnegative()
      })
      .optional(),
    /** Budget the JSON frame, not raw text: ESC expands sixfold and can push a 512 KiB snapshot past a 640 KiB bridge cap.
     * Optional for legacy raw-byte trimming; never infer from client.type because mobile socket clients have no frame cap. */
    snapshotByteBudget: z.number().int().positive().optional(),
    /** Explicit mobile user open/switch: clears a desktop Restore hold without overriding an explicit desktop pin. */
    intent: z.enum(['user']).optional(),
    /** Installation id of the paired desktop opening this stream, so same-row desktops stay distinct. */
    clientInstanceId: z.string().min(1).max(128).optional()
  })
)

/** Credit for Output text the client has parsed, in UTF-16 code units since its previous ack. */
export const TerminalAckOutput = lazyZodSchema(() =>
  z.object({
    streamToken: requiredString('Missing stream token'),
    units: z.number().int().positive()
  })
)

export const TerminalMultiplex = lazyZodSchema(() =>
  z.object({ clientInstanceId: z.string().min(1).max(128).optional() })
)
