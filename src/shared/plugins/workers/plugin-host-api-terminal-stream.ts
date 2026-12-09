import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginTerminalIdSchema } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Terminals one worker may stream at once. */
export const PLUGIN_TERMINAL_STREAM_LIMIT = 8

const terminalId = pluginTerminalIdSchema
const terminalTargetParams = lazyZodSchema(() => z.strictObject({ terminalId }))
const terminalSize = () => ({
  cols: z.number().int().positive(),
  rows: z.number().int().positive()
})
const terminalScreen = () => ({
  /** Redraws the screen, its colors and cursor, and up to 1000 rows of history, when written to an
   *  empty `cols` × `rows` xterm-compatible terminal. */
  ansi: z.string(),
  ...terminalSize()
})

const terminalSnapshotResult = lazyZodSchema(() => z.object(terminalScreen()))
const terminalStreamResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))

/** What `orca.terminals.onStream` listeners hear, in the order the terminal printed it. */
export const pluginTerminalStreamMessageSchema = lazyZodSchema(() =>
  // Why not discriminatedUnion: its JSON Schema (`oneOf`) prints as `JSON` in the typings.
  z.union([
    /** First, and again whenever the worker fell behind and output was dropped: start over from it. */
    z.object({ type: z.literal('snapshot'), terminalId, ...terminalScreen() }),
    /** Output as the terminal printed it, escape sequences included. */
    z.object({ type: z.literal('data'), terminalId, data: z.string() }),
    z.object({ type: z.literal('resize'), terminalId, ...terminalSize() }),
    /** The terminal's process ended; nothing follows. */
    z.object({ type: z.literal('exit'), terminalId })
  ])
)
export type PluginTerminalStreamMessage = z.infer<typeof pluginTerminalStreamMessageSchema>

/** A terminal's styled screen and live output, by the ids `terminal.read` takes. Read-only: they
 *  never resize, focus or show the terminal, so whoever views it sees no change. */
export const PLUGIN_TERMINAL_STREAM_API = {
  'terminal.snapshot': spec({
    summary:
      "A terminal's screen and recent history as ANSI, colors and cursor included, with its size; local or SSH.",
    since: 11,
    scope: 'explicit-terminal',
    capability: 'terminal:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: terminalTargetParams,
    result: terminalSnapshotResult
  }),
  'terminal.subscribe': spec({
    summary: `Streams a terminal, local or SSH, to the worker's \`orca.terminals.onStream\` listeners: a \`snapshot\` (as \`terminal.snapshot\` gives) first, then \`data\` as it prints, \`resize\` and a final \`exit\`. A worker that falls behind gets a new \`snapshot\` in place of the output it missed. Subscribing again starts over; at most ${PLUGIN_TERMINAL_STREAM_LIMIT} terminals at once. A stream keeps the worker running and ends with it.`,
    since: 11,
    scope: 'explicit-terminal',
    capability: 'terminal:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: terminalTargetParams,
    result: terminalStreamResult
  }),
  'terminal.unsubscribe': spec({
    summary:
      "Stops a `terminal.subscribe` stream; nothing more reaches the worker's listeners for it. A terminal it does not stream is not an error.",
    since: 11,
    scope: 'explicit-terminal',
    capability: 'terminal:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: terminalTargetParams,
    result: terminalStreamResult
  })
}
