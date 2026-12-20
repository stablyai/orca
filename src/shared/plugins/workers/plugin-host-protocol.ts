import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  PLUGIN_COMMAND_LIMIT,
  PLUGIN_EVENT_NAMES,
  pluginCommandIdSchema
} from '../manifest/plugin-manifest'
import { PLUGIN_CAPABILITY_KINDS } from '../capabilities/plugin-capabilities'
import { pluginEvent, type PluginEvent } from '../frames/plugin-protocol'
import { pluginWorkerPanelPostSchema } from './plugin-panel-bridge-protocol'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { BOT_MEMORY_CHAT_VISIBILITIES } from '../../bots/bot-memory-chat-scope'

/**
 * The worker fork channel, on the shared envelope (plugin-protocol.ts). Validate both sides:
 * third-party worker code cannot supply trusted structure. Host calls are the worker's `req`s;
 * the methods and events below are the host's lifecycle traffic.
 */

export const PLUGIN_HOST_STRUCTURED_IPC_ENV = 'ORCA_PLUGIN_HOST_STRUCTURED_IPC'

export const WORKER_EVENTS = {
  /** host → worker, {@link PluginWorkerInit}. */
  init: 'init',
  /** worker → host, `{ commands }` registered on activate. */
  ready: 'ready',
  log: 'log',
  fatal: 'fatal',
  shutdown: 'shutdown',
  /** worker → host, {@link PluginWorkerPanelPost}: `orca.panels.post`. */
  panelPost: 'panel.post',
  /** host → worker, {@link PluginDataChanged}: a panel or the person changed storage or settings. */
  dataChanged: 'data.changed'
} as const

/** host → worker requests; the worker answers each with a `res`. */
export const WORKER_METHODS = {
  invokeCommand: 'command.invoke',
  deliverEvent: 'event.deliver',
  /** A panel's `plugin.request`, answered by the handler from `orca.panels.handle`. */
  panelRequest: 'panel.request',
  /** One hook, answered with a decision (plugin-worker-hooks.ts). */
  runHook: 'hook.run',
  memoryTurn: 'memory.turn'
} as const

export const pluginMemoryTurnSchema = lazyZodSchema(() =>
  z.strictObject({
    phase: z.enum(['beforeTurn', 'afterTurn']),
    botId: z.string().min(1).max(256),
    text: z.string().min(1).max(8000),
    chatVisibility: z.enum(BOT_MEMORY_CHAT_VISIBILITIES).optional(),
    isSharedChannel: z.boolean().optional(),
    externalWorkspaceId: z.string().min(1).max(256).optional(),
    externalChannelId: z.string().min(1).max(256).optional(),
    requesterId: z.string().min(1).max(256).optional(),
    isOwnerRequester: z.boolean().optional(),
    personalMemoryAllowed: z.boolean().optional()
  })
)

export const pluginMemoryTurnResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('unhandled') }),
    z.strictObject({ status: z.literal('handled'), note: z.string().max(4000).nullable() })
  ])
)

export type PluginMemoryTurnResult =
  | { status: 'unhandled' }
  | { status: 'handled'; note: string | null }

export const pluginWorkerInitSchema = lazyZodSchema(() =>
  z.object({
    /** Qualified `<publisher>.<id>` key. */
    pluginId: z.string().min(1),
    pluginRoot: z.string().min(1),
    mainEntry: z.string().min(1),
    /** Worker-side early refusals only; host rechecks every call regardless of declared grants. */
    grantedCapabilities: z.array(z.enum(PLUGIN_CAPABILITY_KINDS)),
    /** A development plugin: `host.has` also answers for proposed methods. */
    allowProposed: z.boolean().optional()
  })
)

export const pluginWorkerInvokeParamsSchema = lazyZodSchema(() =>
  z.object({
    commandId: z.string().min(1),
    args: z.unknown().optional()
  })
)

export const pluginWorkerDeliverParamsSchema = lazyZodSchema(() =>
  z.object({
    event: z.enum(PLUGIN_EVENT_NAMES),
    payload: z.unknown()
  })
)

export const pluginWorkerReadySchema = lazyZodSchema(() =>
  z.object({
    /** Command ids the worker registered handlers for (⊆ manifest commands). */
    commands: z.array(pluginCommandIdSchema).max(PLUGIN_COMMAND_LIMIT)
  })
)

export const pluginWorkerLogSchema = lazyZodSchema(() =>
  z.object({
    level: z.enum(['info', 'warn', 'error']),
    message: z.string().max(8192)
  })
)

export const pluginWorkerFatalSchema = lazyZodSchema(() =>
  z.object({ error: z.string().max(8192) })
)

export type PluginWorkerInit = z.infer<typeof pluginWorkerInitSchema>

const pluginWorkerChildEventSchema = lazyZodSchema(() =>
  z.discriminatedUnion('event', [
    z.object({ event: z.literal(WORKER_EVENTS.ready), payload: pluginWorkerReadySchema }),
    z.object({ event: z.literal(WORKER_EVENTS.log), payload: pluginWorkerLogSchema }),
    z.object({ event: z.literal(WORKER_EVENTS.fatal), payload: pluginWorkerFatalSchema }),
    z.object({ event: z.literal(WORKER_EVENTS.panelPost), payload: pluginWorkerPanelPostSchema })
  ])
)

/** A worker → host lifecycle event, or null for anything else. */
export function readPluginWorkerEvent(
  message: PluginEvent
): z.infer<typeof pluginWorkerChildEventSchema> | null {
  const parsed = pluginWorkerChildEventSchema.safeParse(message)
  return parsed.success ? parsed.data : null
}

export function pluginWorkerLog(level: 'info' | 'warn' | 'error', message: string): PluginEvent {
  return pluginEvent(WORKER_EVENTS.log, { level, message: sliceAtCodeUnitLimit(message, 8192) })
}

export function pluginWorkerFatal(error: string): PluginEvent {
  return pluginEvent(WORKER_EVENTS.fatal, { error: sliceAtCodeUnitLimit(error, 8192) })
}

export const PLUGIN_WORKER_READY_TIMEOUT_MS = 10_000
export const PLUGIN_WORKER_INVOKE_TIMEOUT_MS = 30_000
/** Bounds deactivate on shutdown: the parent SIGKILLs after it, and an orphaned worker exits after it. */
export const PLUGIN_WORKER_SHUTDOWN_GRACE_MS = 2_000
/** Dispose idle workers and refork on their next trigger. */
export const PLUGIN_WORKER_IDLE_REAP_MS = 5 * 60_000
/** How often the main process sweeps for idle workers. */
export const PLUGIN_WORKER_REAP_INTERVAL_MS = 60_000
/** Default cap on concurrently-active workers; excess activations queue. */
export const PLUGIN_WORKER_MAX_ACTIVE_DEFAULT = 5
/** Soft cap on always-running hook workers, which hold no slot of the cap above. */
export const PLUGIN_WORKER_MAX_KEEP_WARM_DEFAULT = 16
